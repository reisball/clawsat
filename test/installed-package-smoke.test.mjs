import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isolatedEnvironment, smokeInstalledPackage, verifyInspection, verifySetupHelp } from "../scripts/smoke-installed-package.mjs";

test("smoke subprocess environment excludes ambient credentials, profiles and Node hooks", () => {
  const env = isolatedEnvironment("/disposable", {
    PATH: "/bin", OPENCLAW_STATE_DIR: "/real", OPENCLAW_CONFIG_PATH: "/real/config",
    OPENCLAW_GATEWAY_TOKEN: "secret", NODE_OPTIONS: "--require=host-hook",
    NODE_PATH: "/host", npm_config_registry: "https://private.example",
    NPM_TOKEN: "secret", CLAWSAT_PSK: "secret", HOME: "/real",
  });
  assert.equal(env.PATH, "/bin");
  for (const key of ["OPENCLAW_GATEWAY_TOKEN", "NODE_OPTIONS", "NODE_PATH",
    "npm_config_registry", "NPM_TOKEN", "CLAWSAT_PSK"]) assert.equal(env[key], undefined);
  assert.equal(env.HOME, "/disposable");
  assert.equal(env.OPENCLAW_STATE_DIR, join("/disposable", "state"));
  assert.equal(env.npm_config_offline, "false");
  assert.equal(isolatedEnvironment("/disposable", { NPM_CONFIG_OFFLINE: "true" }).npm_config_offline, "true");
});

const setupHelp = `Usage: openclaw clawsat setup [options]
Interactively add or recover one Wi-Fi-connected Voice PE
Options:
  --retry-after-reset
  --retry-provisioning
  -h, --help
`;

for (const failAt of [1, 2, 3, 4, 0]) {
  test(`native checker uses local pack and cleans disposable state (failure stage ${failAt})`, () => {
    const parent = mkdtempSync(join(tmpdir(), "clawsat-smoke-unit-"));
    try {
      const sdk = join(parent, "sdk"), repo = join(parent, "repo");
      mkdirSync(sdk); mkdirSync(repo);
      writeFileSync(join(sdk, "package.json"), JSON.stringify({ version: "2026.12.16" }));
      writeFileSync(join(repo, "package.json"), JSON.stringify({ version: "0.2.2" }));
      const artifact = { name: "@reisball/clawsat", version: "0.2.2",
        filename: "reisball-clawsat-0.2.2.tgz", files: ["dist/onboarding-sdk/index.js", "dist/onboarding-sdk/esphome-client.js"].map(path => ({ path })) };
      let calls = 0, root;
      const run = (command, args, options) => {
        calls++;
        root = options.env.HOME;
        assert.notEqual(root, parent);
        assert.equal(options.env.OPENCLAW_GATEWAY_TOKEN, undefined);
        assert.equal(readFileSync(options.env.npm_config_userconfig, "utf8"), "");
        if (calls === failAt) throw new Error("synthetic process failure");
        if (calls === 1) {
          assert.ok(args.includes("pack"));
          assert.ok(args.includes("--ignore-scripts=false"));
          assert.equal(options.cwd, repo);
          assert.equal(args.at(-1), root);
          return JSON.stringify([artifact]);
        }
        assert.equal(command, process.execPath);
        assert.equal(args[0], join(sdk, "openclaw.mjs"));
        assert.equal(options.cwd, root);
        if (calls === 2) {
          assert.deepEqual(args.slice(1), ["plugins", "install", join(root, artifact.filename),
            "--force", "--accept-capabilities"]);
          return "";
        }
        if (calls === 4) {
          assert.deepEqual(args.slice(1), ["clawsat", "setup", "--help"]);
          return setupHelp;
        }
        assert.deepEqual(args.slice(1), ["plugins", "inspect", "clawsat", "--runtime", "--json"]);
        const installed = join(options.env.OPENCLAW_STATE_DIR, "extensions", "clawsat");
        mkdirSync(installed, { recursive: true });
        writeFileSync(join(installed, "index.mjs"), "");
        writeFileSync(join(installed, "package.json"), JSON.stringify(artifact));
        return JSON.stringify({ inspectionScope: "cli", gatewayRuntime: null,
          plugin: { id: "clawsat", version: "0.2.2", status: "loaded", imported: true,
            channelIds: ["clawsat"], source: join(installed, "index.mjs") },
          cliCommands: [], tools: [{ names: ["clawsat_setup", "clawsat_end_conversation"] }] });
      };
      const check = () => smokeInstalledPackage({ ambient: { OPENCLAW_TEST_SDK_ROOT: sdk,
        OPENCLAW_GATEWAY_TOKEN: "secret" }, repo, run, temporaryParent: parent, log() {} });
      if (failAt) assert.throws(check, /synthetic process failure/);
      else assert.doesNotThrow(check);
      assert.equal(calls, failAt || 4);
      assert.deepEqual(readdirSync(parent).sort(), ["repo", "sdk"]);
      assert.ok(root);
    } finally { rmSync(parent, { recursive: true, force: true }); }
  });
}

test("runtime discovery fails closed for unloaded or wrong channel plugins", () => {
  assert.throws(() => verifyInspection({ inspectionScope: "cli", gatewayRuntime: null,
    plugin: { id: "clawsat", version: "0.2.2", status: "error", error: "load failed" } },
    { version: "0.2.2" }, "/unused"), /load failed/);
  assert.throws(() => verifyInspection({ inspectionScope: "cli", gatewayRuntime: {} },
    { version: "0.2.2" }, "/unused"), /must not have a Gateway/);
});

test("runtime source and tool registration must come from the installed archive", () => {
  const root = mkdtempSync(join(tmpdir(), "clawsat-source-unit-"));
  try {
    const installed = join(root, "installed"), checkout = join(root, "checkout.mjs");
    mkdirSync(installed);
    writeFileSync(join(installed, "index.mjs"), "");
    writeFileSync(checkout, "");
    const report = { inspectionScope: "cli", gatewayRuntime: null,
      plugin: { id: "clawsat", version: "0.2.2", status: "loaded", imported: true,
        channelIds: ["clawsat"], source: checkout },
      cliCommands: [], tools: [{ names: ["clawsat_setup", "clawsat_end_conversation"] }] };
    const check = () => verifyInspection(report, { version: "0.2.2" }, installed);
    assert.throws(check, /installed archive/);
    report.plugin.source = join(installed, "index.mjs");
    report.tools = [];
    assert.throws(check, /Missing setup tool/);
    report.tools = [{ names: ["clawsat_setup"] }];
    assert.throws(check, /Missing conversation end tool/);
    report.tools = [{ names: ["clawsat_setup", "clawsat_end_conversation"] }];
    assert.doesNotThrow(check);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("setup CLI registration is exercised through help, not manifest declarations", () => {
  assert.doesNotThrow(() => verifySetupHelp(setupHelp));
  for (const help of ["", "Usage: openclaw [options] [command]", setupHelp.replace("clawsat setup", "other setup"),
    setupHelp.replace("--retry-after-reset", ""), setupHelp.replace("--retry-provisioning", "")]) {
    assert.throws(() => verifySetupHelp(help), /Missing setup CLI/);
  }
});
