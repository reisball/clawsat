import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// Optional locally, mandatory when CI supplies its installed package list.
// Every requested package runs separately; unsupported layouts fail, never skip.
const artifacts = JSON.parse(process.env.CLAWSAT_OPENCLAW_ARTIFACTS ?? "[]");
assert.ok(Array.isArray(artifacts), "CLAWSAT_OPENCLAW_ARTIFACTS must be a JSON array");
test("actual SDK channel entry registers agent setup in full and tool-discovery modes", {
  skip: artifacts.length ? false : "Set CLAWSAT_OPENCLAW_ARTIFACTS to existing local package directories.",
}, async t => {
  for (const artifact of artifacts) {
    await t.test(artifact, () => {
      const run = spawnSync(process.execPath, [
        fileURLToPath(new URL("../test-support/sdk-compat/setup-agent-sdk-runner.mjs", import.meta.url)),
      ], {
        cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 120_000,
        env: { ...process.env, CLAWSAT_SDK_ARTIFACT: artifact },
      });
      assert.ifError(run.error);
      assert.equal(run.status, 0, run.stderr);
      const expectedVersion = JSON.parse(readFileSync(join(artifact, "package.json"), "utf8")).version;
      assert.equal(run.stdout.trim(), expectedVersion);
      console.log("SDK entry registration:", run.stdout.trim());
    });
  }
});

test("conversation end tool requests native always-loaded placement", () => {
  const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.toolMetadata, {
    clawsat_end_conversation: { loading: "always" },
  });
});

test("manifest declares the exact agent tool contract required by the real registrar", () => {
  const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.contracts?.tools, ["clawsat_setup", "clawsat_end_conversation"]);
});
