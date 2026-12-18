import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// Optional local-artifact check. Never installs/downloads a host package.
const artifacts = JSON.parse(process.env.CLAWSAT_OPENCLAW_ARTIFACTS ?? "[]");
test("actual SDK channel entry registers agent setup in full and tool-discovery modes", {
  skip: artifacts.length ? false : "Set CLAWSAT_OPENCLAW_ARTIFACTS to existing local package directories.",
}, () => {
  for (const artifact of artifacts) {
    const script = `
      import assert from "node:assert/strict";
      import { createRequire, registerHooks } from "node:module";
      import { readFileSync } from "node:fs";
      import { pathToFileURL } from "node:url";
      const artifact = process.env.CLAWSAT_SDK_ARTIFACT;
      const require = createRequire(artifact + "/package.json");
      const exports = JSON.parse(readFileSync(artifact + "/package.json", "utf8")).exports;
      const paths = new Map(Object.keys(exports).filter(key => key.startsWith("./plugin-sdk/"))
        .map(key => ["openclaw" + key.slice(1), require.resolve("openclaw" + key.slice(1))]));
      registerHooks({ resolve(specifier, ctx, next) {
        if (specifier.startsWith("openclaw/plugin-sdk/"))
          return { shortCircuit: true, url: pathToFileURL(paths.get(specifier)).href };
        return next(specifier, ctx);
      } });
      const { default: entry } = await import("./index.mjs");
      for (const registrationMode of ["tool-discovery", "full"]) {
        const tools = [], hooks = [];
        entry.register({ registrationMode,
          get runtime() { if (registrationMode === "tool-discovery") throw Error("global runtime dependency"); return {}; },
          registerChannel() {}, registerCli() {},
          registerTool(factory, opts) { tools.push({ factory, opts }); },
          on(name, fn, opts) { hooks.push({ name, fn, opts }); },
        });
        assert.equal(tools.length, 1);
        assert.equal(hooks.length, 1);
        assert.equal(tools[0].factory.contextVersion, 2);
        assert.equal(tools[0].factory.create({ senderIsOwner: false }), null);
        const tool = tools[0].factory.create({ senderIsOwner: true, assertInvocationCurrent() {} });
        assert.equal(tool.name, "clawsat_setup");
        assert.deepEqual(hooks[0].opts.matcher, ["clawsat_setup"]);
      }
      console.log(JSON.parse(readFileSync(artifact + "/package.json", "utf8")).version);
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: new URL("..", import.meta.url), encoding: "utf8",
      env: { ...process.env, CLAWSAT_SDK_ARTIFACT: artifact },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /2026\./);
    console.log("SDK entry registration:", run.stdout.trim());
  }
});
