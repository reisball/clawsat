import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { usesLegacyAgentOutcome, usesLegacyToolLoading, usesPrivateToolLoadingPlanner } from "./sdk-contracts.mjs";
const artifact = process.env.CLAWSAT_SDK_ARTIFACT;
const sdkVersion = JSON.parse(readFileSync(artifact + "/package.json", "utf8")).version;
// Verified legacy contracts only; unknown/newer SDKs retain the strict assertions.
const legacyRenderer = ["2026.11.10", "2026.12.6"].includes(sdkVersion);
// Outcome and renderer contracts are separate on extended-stable.
const legacyOutcome = usesLegacyAgentOutcome(sdkVersion);
const sdkParent = pathToFileURL(artifact + "/package.json").href;
registerHooks({ resolve(specifier, ctx, next) {
  if (specifier.startsWith("openclaw/plugin-sdk/"))
    return next(specifier, { ...ctx, parentURL: sdkParent });
  return next(specifier, ctx);
} });
const { readAgentRunTerminalOutcome } = await import("openclaw/plugin-sdk/channel-inbound");
const nativeSessions = await import("openclaw/plugin-sdk/session-store-runtime");
assert.equal(typeof nativeSessions.resolveStorePath, "function");
assert.equal(typeof nativeSessions.readRecentUserAssistantTextForSession, "function");
const nativeSessionRoot = mkdtempSync(join(tmpdir(), "clawsat-native-context-"));
try {
  const agentId = "clawsat-sdk-fixture";
  const storePath = nativeSessions.resolveStorePath(join(nativeSessionRoot, "{agentId}", "sessions.json"), { agentId });
  assert.ok(storePath.startsWith(nativeSessionRoot));
  const recent = await nativeSessions.readRecentUserAssistantTextForSession({
    agentId, storePath, sessionKey: `agent:${agentId}:clawsat:default:direct:fixture`, limit: 4,
  });
  assert.deepEqual(recent, [], "native reader handles a new scoped voice session without invented context");
} finally { rmSync(nativeSessionRoot, { recursive: true, force: true }); }
const { withConversationDecision } = await import("../../src/conversation-agent.mjs");
const { runOpenClawVoiceTurn } = await import("../../src/openclaw-turn.mjs");
assert.equal(typeof readAgentRunTerminalOutcome, "function");
// Synthetic host annotations exercise the real public reader, not a local replacement.
// Only this fixture knows the host's annotation; production code imports the accessor.
for (const outcome of ["failed", "aborted", "completed", undefined]) {
  let spoke = false;
  const dispatchResult = outcome === undefined ? { commandReply: true } :
    { [Symbol.for("openclaw.agentRunTerminalOutcome")]: outcome };
  // v2026.11.10 src/channels/turn/agent-run-terminal-outcome.ts and the
  // installed 2026.12.6 reader only recognize completed/failed. Tested
  // 2026.12.13/16 and newer SDKs must also recognize aborted.
  const expected = legacyOutcome && outcome === "aborted" ? undefined : outcome;
  assert.equal(readAgentRunTerminalOutcome(dispatchResult), expected,
    `OpenClaw ${sdkVersion}: ${String(outcome)} outcome contract`);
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
  if (expected === "failed" || expected === "aborted") {
    await assert.rejects(run, /dispatch failed/);
    assert.equal(spoke, false);
  } else {
    assert.equal((await run).kind, "audio");
    assert.equal(spoke, true);
  }
}
const { default: entry } = await import("../../index.mjs");
const manifest = JSON.parse(readFileSync("./openclaw.plugin.json", "utf8"));
// Evaluate the unmodified installed registerTool body and its actual name
// normalizers in an isolated registry. Schema diagnostics/lifecycle adapters
// are inert here: no live loader/profile/provider access is needed.
const { loadSdkInternals } = await import("./sdk-bundle-fixture.mjs");
const { registrar, sanitize, exceedsLimit, notify, toolGuidance, manifestLoaders, importNamed } = await loadSdkInternals(artifact);
// These verified older normalizers safely ignore the native loading hint.
const legacyLoading = usesLegacyToolLoading(sdkVersion);
for (const loadManifest of manifestLoaders) {
  const parsedManifest = loadManifest(process.cwd());
  assert.equal(parsedManifest.ok, true, parsedManifest.error);
  assert.equal(parsedManifest.manifest.toolMetadata?.clawsat_end_conversation?.loading,
    legacyLoading ? undefined : "always", "OpenClaw " + sdkVersion + ": native loading hint");
}
const checkPlanner = !legacyLoading && !usesPrivateToolLoadingPlanner(sdkVersion);
const selectAlwaysLoaded = checkPlanner ? await importNamed("selectAlwaysLoadedPluginToolNames") : undefined;
const markTool = checkPlanner ? await importNamed("setPluginToolMeta") : undefined;
const rejected = [], rejectedTools = [];
registrar(rejectedTools, rejected)({ id: "clawsat", toolNames: [] }, { contextVersion: 2, create() {} }, { name: "clawsat_setup" });
assert.equal(rejectedTools.length, 0);
assert.match(rejected[0], /contracts.tools/);
assert.equal(exceedsLimit(sanitize("x".repeat(513)), 512), true);
assert.equal(exceedsLimit(sanitize("x".repeat(512)), 512), false);
assert.equal(exceedsLimit(sanitize("🙂".repeat(512)), 512), false);
assert.equal(exceedsLimit(sanitize("🙂".repeat(513)), 512), true);
// v2026.11.10 src/infra/exec-approval-text-sanitize.ts and installed 12.6
// normalize U+2028/U+2029 to newlines. In 12.13/16 they remain visible escapes.
// Assert that contract explicitly, including the 512-codepoint boundary.
for (const point of [0x2028, 0x2029]) {
  const separator = String.fromCodePoint(point);
  assert.equal(sanitize(separator), legacyRenderer ? "\n" : `\\u{${point.toString(16)}}`);
  assert.equal(exceedsLimit(sanitize(separator.repeat(64)), 512), false);
  assert.equal(exceedsLimit(sanitize(separator.repeat(65)), 512), !legacyRenderer);
}
// Compare plans against the actual gateway renderer, including invisible Unicode
// expansion and ordinary astral/text rooms. The product deliberately retains the
// newer conservative limit even on hosts that normalize Unicode separators.
let conservativeRejections = 0;
const { registerSetupAgent } = await import("../../src/setup-agent.mjs");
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
  const rendered = sanitize(expected);
  let overflow = exceedsLimit(rendered, 512);
  if (point === 0x2028 || point === 0x2029) {
    const escaped = expected.replace(/[\u2028\u2029]/g,
      char => `\\u{${char.codePointAt(0).toString(16)}}`);
    assert.equal(rendered, legacyRenderer ? expected.replace(/[\u2028\u2029]/g, "\n") : escaped);
    const conservativeOverflow = exceedsLimit(escaped, 512);
    if (legacyRenderer && conservativeOverflow) {
      assert.equal(overflow, false, "legacy renderer fits; product must still reject");
      conservativeRejections++;
    } else assert.equal(overflow, conservativeOverflow);
    overflow = conservativeOverflow;
  }
  if (overflow) await assert.rejects(invokeSetup({ ...planArgs, location }), /native approval display/);
  else {
    const planned = await invokeSetup({ ...planArgs, location });
    assert.equal(planned.approval, expected);
    assert.equal(exceedsLimit(sanitize(planned.approval), 512), false);
  }
}
assert.equal(conservativeRejections, legacyRenderer ? 4 : 0,
  "both legacy separators at 50/100 repetitions retain conservative rejection");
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
  assert.equal(tools.length, 2);
  assert.equal(hooks.length, 1);
  assert.equal(tools[0].contextVersion, 2);
  assert.throws(() => tools[0].factory({ senderIsOwner: true }), /host invocation authority/);
  assert.equal(tools[0].factory({ senderIsOwner: false, assertInvocationCurrent() {} }), null);
  const tool = tools[0].factory({ senderIsOwner: true, assertInvocationCurrent() {} });
  assert.equal(tool.name, "clawsat_setup");
  assert.deepEqual(hooks[0].opts.matcher, ["clawsat_setup"]);
  assert.equal(tools[1].contextVersion, 2);
  assert.equal(tools[1].workspaceAccess, false);
  assert.match(tools[1].promptGuidance, /Danke/);
  const guidanceTools = tools.map(tool => ({ ...tool, pluginId: "clawsat" }));
  assert.deepEqual(toolGuidance(guidanceTools, ["clawsat_end_conversation"]), [tools[1].promptGuidance]);
  assert.deepEqual(toolGuidance(guidanceTools, [" CLAWSAT_END_CONVERSATION "]), [tools[1].promptGuidance]);
  assert.deepEqual(toolGuidance(guidanceTools, ["clawsat_setup", "unrelated"]), []);
  assert.deepEqual(toolGuidance(guidanceTools, []), []);
  assert.throws(() => tools[1].factory({}), /host invocation authority/);
  const voiceContext = { sessionKey: "agent:sdk:clawsat:default:direct:fixture",
    runId: "clawsat-sdk-conversation", messageChannel: "clawsat", assertInvocationCurrent() {} };
  assert.equal(tools[1].factory(voiceContext), null);
  const decision = await withConversationDecision(voiceContext, async () => {
    assert.equal(tools[1].factory({ ...voiceContext, runId: "different-run" }), null);
    assert.equal(tools[1].factory({ ...voiceContext, messageChannel: "other" }), null);
    const ending = tools[1].factory(voiceContext);
    assert.equal(ending.name, "clawsat_end_conversation");
    if (selectAlwaysLoaded) {
      // Exercise the host planner with resolver-shaped metadata. The native
      // manifest read above separately checks the actual loading declaration;
      // this does not claim a complete resolver/model run.
      assert.deepEqual(selectAlwaysLoaded([ending]), []);
      markTool(ending, { pluginId: "clawsat", optional: false, alwaysLoadedRank: 0 });
      assert.deepEqual(selectAlwaysLoaded([ending]), [ending.name]);
    }
    const response = await ending.execute("end", {});
    assert.equal(response.details.endConversation, true);
    return "normal final answer";
  });
  assert.deepEqual(decision, { value: "normal final answer", endConversation: true });
  assert.equal(tools[1].factory(voiceContext), null);
}
console.log(sdkVersion);
