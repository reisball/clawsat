// Native install + CLI-local runtime discovery. No Gateway/account is started.
// OPENCLAW_TEST_SDK_ROOT: an existing OpenClaw package, never downloaded here.
// Optional OPENCLAW_TEST_NPM_CACHE: an existing dependency-only npm cache.
// npm_config_offline=true (or NPM_CONFIG_OFFLINE=true) forbids installer fetching.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

export function isolatedEnvironment(root, ambient = {}) {
  const env = {};
  // Windows needs these to launch Node/npm; deliberately omit credentials,
  // NODE_OPTIONS/NODE_PATH, npm registry/auth settings and OpenClaw overrides.
  for (const key of ["PATH", "Path", "SystemRoot", "WINDIR", "PATHEXT", "COMSPEC"])
    if (ambient[key]) env[key] = ambient[key];
  return {
    ...env, HOME: root, USERPROFILE: root, OPENCLAW_HOME: root,
    APPDATA: join(root, "appdata"), LOCALAPPDATA: join(root, "localappdata"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
    XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "xdg-state"),
    TMPDIR: root, TMP: root, TEMP: root,
    OPENCLAW_STATE_DIR: join(root, "state"),
    OPENCLAW_CONFIG_PATH: join(root, "state", "openclaw.json"),
    OPENCLAW_GATEWAY_PORT: "1",
    npm_config_userconfig: join(root, "npmrc"),
    npm_config_globalconfig: join(root, "global-npmrc"),
    npm_config_cache: ambient.OPENCLAW_TEST_NPM_CACHE
      ? realpathSync(ambient.OPENCLAW_TEST_NPM_CACHE) : join(root, "npm-cache"),
    npm_config_offline: String((ambient.npm_config_offline ?? ambient.NPM_CONFIG_OFFLINE) === "true"),
    npm_config_audit: "false", npm_config_fund: "false",
    npm_config_update_notifier: "false",
  };
}

export function verifyInspection(report, artifact, installed) {
  const { plugin } = report;
  assert.equal(report.inspectionScope, "cli", "Expected CLI-local runtime inspection");
  assert.equal(report.gatewayRuntime, null, "Disposable profile must not have a Gateway");
  assert.equal(plugin.id, "clawsat");
  assert.equal(plugin.version, artifact.version);
  assert.equal(plugin.status, "loaded", plugin.error);
  assert.equal(plugin.imported, true);
  assert.deepEqual(plugin.channelIds, ["clawsat"]);
  assert.equal(realpathSync(plugin.source), realpathSync(join(installed, "index.mjs")),
    "Runtime must import the installed archive, not the checkout");
  assert.ok(report.tools.some(tool => tool.names.includes("clawsat_setup")), "Missing setup tool registration");
  assert.ok(report.tools.some(tool => tool.names.includes("clawsat_end_conversation")),
    "Missing conversation end tool registration");
}

export function verifySetupHelp(help) {
  assert.match(help, /Usage: openclaw clawsat setup \[options\]/, "Missing setup CLI registration");
  for (const option of ["--retry-after-reset", "--retry-provisioning"])
    assert.ok(help.includes(option), `Missing setup CLI option: ${option}`);
}

export function smokeInstalledPackage({
  ambient = process.env, repo = repoRoot, run = execFileSync,
  // Avoid an inherited TMPDIR pointing inside the real agent profile on POSIX.
  temporaryParent = process.platform === "win32" ? tmpdir() : "/tmp", log = console.log,
} = {}) {
  assert.ok(ambient.OPENCLAW_TEST_SDK_ROOT, "Set OPENCLAW_TEST_SDK_ROOT to an existing OpenClaw package");
  const sdk = realpathSync(ambient.OPENCLAW_TEST_SDK_ROOT);
  const sdkVersion = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")).version;
  const root = mkdtempSync(join(temporaryParent, "clawsat-installed-smoke-"));
  try {
    const env = isolatedEnvironment(root, ambient);
    writeFileSync(env.npm_config_userconfig, "");
    writeFileSync(env.npm_config_globalconfig, "");
    mkdirSync(env.OPENCLAW_STATE_DIR, { recursive: true });
    writeFileSync(env.OPENCLAW_CONFIG_PATH, JSON.stringify({
      logging: { file: join(root, "openclaw.log") },
    }));
    const options = { cwd: root, env, encoding: "utf8", timeout: 240_000, maxBuffer: 8 * 1024 * 1024 };
    const npm = ambient.npm_execpath;
    assert.ok(npm || process.platform !== "win32", "On Windows invoke via npm so npm_execpath is available");
    // Run prepack/prepare: the onboarding SDK must be in the actual archive.
    // Explicit false also prevents repository .npmrc ignore-scripts from skipping it.
    const [artifact] = JSON.parse(run(npm ? process.execPath : "npm",
      [...(npm ? [npm] : []), "pack", "--ignore-scripts=false", "--json", "--pack-destination", root],
      { ...options, cwd: repo }));
    assert.equal(artifact.name, "@reisball/clawsat");
    assert.equal(artifact.version, JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version);
    for (const path of ["dist/onboarding-sdk/index.js", "dist/onboarding-sdk/esphome-client.js"])
      assert.ok(artifact.files.some(file => file.path === path),
        `Prepared onboarding SDK file missing from archive: ${path}`);
    assert.equal(artifact.filename, `reisball-clawsat-${artifact.version}.tgz`);
    const openclaw = (...args) => run(process.execPath, [join(sdk, "openclaw.mjs"), ...args], options);
    const cli = (...args) => openclaw("plugins", ...args);
    cli("install", join(root, artifact.filename), "--force", "--accept-capabilities");
    // Verified versioned upstream src/cli/plugins-cli.ts and
    // src/cli/plugins-lifecycle-client.ts at v2026.11.10 and v2026.12.16:
    // https://github.com/openclaw/openclaw/tree/v2026.11.10/src/cli
    // https://github.com/openclaw/openclaw/tree/v2026.12.16/src/cli
    // Both versions support these flags. Their lifecycle
    // resolver contacts a Gateway only with an active lock in this state/temp
    // namespace; this fresh namespace has none. Port 1 is defense in depth.
    const report = JSON.parse(cli("inspect", "clawsat", "--runtime", "--json"));
    const installed = join(env.OPENCLAW_STATE_DIR, "extensions", "clawsat");
    verifyInspection(report, artifact, installed);
    // Runtime inspection uses full registration, whereas defineChannelPluginEntry
    // invokes registerCliMetadata only in CLI-metadata mode. Its cliCommands can
    // therefore be empty even when the real CLI is registered. Exercise that
    // separate path; --help never invokes the interactive/device setup action.
    verifySetupHelp(openclaw("clawsat", "setup", "--help"));
    const installedPackage = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
    assert.equal(installedPackage.name, artifact.name);
    assert.equal(installedPackage.version, artifact.version);
    log(`Native installed-package smoke passed: ClawSat ${artifact.version}, OpenClaw ${sdkVersion}, Node ${process.version}; channel, setup CLI and tool registered (no Gateway/device/model run).`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { smokeInstalledPackage(); }
  catch (error) {
    // All child output is from the isolated profile; retain it for CI diagnosis.
    console.error(error.stderr?.toString() || error.message);
    process.exitCode = 1;
  }
}
