import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
      const { readAgentRunTerminalOutcome } = await import("openclaw/plugin-sdk/channel-inbound");
      const { runOpenClawVoiceTurn } = await import("./src/openclaw-turn.mjs");
      assert.equal(typeof readAgentRunTerminalOutcome, "function");
      // Synthetic host annotations exercise the real public reader, not a local replacement.
      // Only this fixture knows the host's annotation; production code imports the accessor.
      for (const outcome of ["failed", "aborted", "completed", undefined]) {
        let spoke = false;
        const dispatchResult = outcome === undefined ? { commandReply: true } :
          { [Symbol.for("openclaw.agentRunTerminalOutcome")]: outcome };
        const run = runOpenClawVoiceTurn({
          api: { config: {}, runtime: {
            mediaUnderstanding: { async transcribeAudioFile() { return { text: "fixture" }; } },
            channel: { inbound: { async dispatch(input) {
              await input.delivery.deliver({ text: "fixture reply" }, { kind: "final" });
              if (outcome !== undefined) input.replyOptions.onAgentRunTerminalOutcome("completed");
              return { dispatched: true, admission: { kind: "dispatch" }, dispatchResult };
            } } },
          } },
          accountId: "test", route: { agentId: "test", accountId: "test", channel: "clawsat",
            sessionKey: "agent:test:clawsat:direct:fixture" },
          ctxPayload: { SessionKey: "agent:test:clawsat:direct:fixture" }, pcm: Buffer.alloc(64),
          readAgentRunTerminalOutcome,
          async synthesizeSpeech() { spoke = true; return { success: true, outputFormat: "wav",
            fileExtension: ".wav", audioBuffer: Buffer.from("fixture") }; },
        });
        if (outcome === "failed" || outcome === "aborted") {
          await assert.rejects(run, /dispatch failed/);
          assert.equal(spoke, false);
        } else {
          assert.equal((await run).kind, "audio");
          assert.equal(spoke, true);
        }
      }
      const { default: entry } = await import("./index.mjs");
      const manifest = JSON.parse(readFileSync("./openclaw.plugin.json", "utf8"));
      // Evaluate the unmodified installed registerTool body and its actual name
      // normalizers in an isolated registry. Schema diagnostics/lifecycle adapters
      // are inert here: no live loader/profile/provider access is needed.
      const { readdirSync } = await import("node:fs");
      const dist = artifact + "/dist/";
      const sourceFile = readdirSync(dist).find(name => name.startsWith("loader-runtime-load-") && name.endsWith(".mjs") && readFileSync(dist + name, "utf8").includes("const registerTool=(r,i,o)=>"));
      assert.ok(sourceFile, "local SDK registrar artifact");
      const source = readFileSync(dist + sourceFile, "utf8");
      const start = source.indexOf("const registerTool=(r,i,o)=>");
      const end = source.indexOf(";const registerHook=", start);
      const namesStart = source.indexOf("function normalizePluginToolContractNames");
      const namesEnd = source.indexOf("//!src/plugins/registry-registrars-host", namesStart);
      assert.ok(start >= 0 && end > start && namesStart >= 0 && namesEnd > namesStart, "known registrar extraction boundaries");
      function registrar(tools, errors) {
        return new Function("t", "n", "a", "s", "c", "getPluginInstance", "inspectOpenDictionaryToolSchemas",
          "recordPluginLoadDiagnostic", "e", "hasHostDistributedToolEntry",
          source.slice(namesStart, namesEnd) + source.slice(start, end) + ";return registerTool;")(
          { tools }, (_record, error) => errors.push(error), (_record, payload) => payload,
          new Set(), new WeakMap(), () => undefined, () => [], () => {}, { pushDiagnostic() {} }, () => false);
      }
      const rejected = [], rejectedTools = [];
      registrar(rejectedTools, rejected)({ id: "clawsat", toolNames: [] }, { contextVersion: 2, create() {} }, { name: "clawsat_setup" });
      assert.equal(rejectedTools.length, 0);
      assert.match(rejected[0], /contracts.tools/);
      const sanitizerFile = readdirSync(dist).find(name => name.startsWith("exec-approval-text-sanitize-") && name.endsWith(".mjs"));
      const sanitizer = await import(pathToFileURL(dist + sanitizerFile).href);
      assert.equal(sanitizer.n(sanitizer.a("x".repeat(513)), 512), true);
      assert.equal(sanitizer.n(sanitizer.a("x".repeat(512)), 512), false);
      // Compare accepted/rejected plans against the actual gateway renderer,
      // including invisible Unicode expansion and ordinary astral/text rooms.
      const { registerSetupAgent } = await import("./src/setup-agent.mjs");
      let setupTool;
      registerSetupAgent({ on() {}, registerTool(factory) {
        setupTool = factory.create({ senderIsOwner: true, sessionKey: "renderer-test",
          requesterSenderId: "owner", assertInvocationCurrent() {} });
      } }, {
        readConfig: async () => ({}),
        makeClient() { return {
          isEncrypted: true, async connect() {}, disconnect() {},
          capabilities: () => ({ voiceAssistant: { apiAudio: true } }),
          deviceInfo: () => ({ name: "voice-test", macAddress: "aabbccddeeff",
            projectName: "Nabu Casa.Home Assistant Voice PE", projectVersion: "1.0",
            esphomeVersion: "2026.7.0", apiEncryptionProvisionable: true }),
        }; },
      });
      const invokeSetup = async args => JSON.parse((await setupTool.execute("renderer", args)).content[0].text);
      const inspected = await invokeSetup({ action: "inspect", host: "192.168.1.20" });
      const planArgs = { action: "plan", inspectionId: inspected.inspectionId,
        location: "Test room", playbackHost: "192.168.1.10" };
      const base = await invokeSetup(planArgs);
      const codepoints = [0xA0, 0x1680, ...Array.from({ length: 11 }, (_, i) => 0x2000 + i),
        0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0x115F, 0x1160, 0x3164, 0xFFA0,
        0xE9, 0x6F22, 0x1F642, 0x20, 0x22, 0x5C];
      for (const point of codepoints) for (const repetitions of [1, 50, 100]) {
        const location = String.fromCodePoint(point).repeat(repetitions);
        if (location.length > 100) continue;
        const expected = base.approval.replace(JSON.stringify("Test room"), JSON.stringify(location));
        const overflow = sanitizer.n(sanitizer.a(expected), 512);
        if (overflow) await assert.rejects(invokeSetup({ ...planArgs, location }), /native approval display/);
        else {
          const planned = await invokeSetup({ ...planArgs, location });
          assert.equal(sanitizer.n(sanitizer.a(planned.approval), 512), false);
        }
      }
      const policyFile = readdirSync(dist).find(name => name.startsWith("agent-tools.before-tool-call.policy-") && name.endsWith(".mjs"));
      const policy = readFileSync(dist + policyFile, "utf8");
      const notifyStart = policy.indexOf("function notifyPluginApprovalResolution(");
      const notifyEnd = policy.indexOf("function resolvePermittedPluginApprovalResolution(", notifyStart);
      assert.ok(notifyStart >= 0 && notifyEnd > notifyStart, "native onResolution notifier");
      const notify = new Function("log", policy.slice(notifyStart, notifyEnd) + ";return notifyPluginApprovalResolution;")({ warn(error) { throw Error(error); } });
      let resolution;
      notify({ onResolution(value) { resolution = value; } }, "allow-once");
      assert.equal(resolution, "allow-once");
      for (const registrationMode of ["tool-discovery", "full"]) {
        const tools = [], hooks = [], errors = [];
        const record = { id: "clawsat", contracts: manifest.contracts, toolNames: [], origin: "workspace" };
        const registerTool = registrar(tools, errors);
        entry.register({ registrationMode,
          get runtime() { if (registrationMode === "tool-discovery") throw Error("global runtime dependency"); return {}; },
          registerChannel() {}, registerCli() {},
          registerTool(factory, opts) { registerTool(record, factory, opts); },
          on(name, fn, opts) { hooks.push({ name, fn, opts }); },
        });
        assert.deepEqual(errors, []);
        assert.equal(tools.length, 1);
        assert.equal(hooks.length, 1);
        assert.equal(tools[0].contextVersion, 2);
        assert.throws(() => tools[0].factory({ senderIsOwner: true }), /host invocation authority/);
        assert.equal(tools[0].factory({ senderIsOwner: false, assertInvocationCurrent() {} }), null);
        const tool = tools[0].factory({ senderIsOwner: true, assertInvocationCurrent() {} });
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

test("manifest declares the exact agent tool contract required by the real registrar", () => {
  const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.contracts?.tools, ["clawsat_setup"]);
});
