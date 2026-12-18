import { test } from "node:test";
import assert from "node:assert/strict";
import { registerSetupAgent } from "../src/setup-agent.mjs";

const info = { name: "voice-test", macAddress: "aa:bb:cc:dd:ee:ff",
  projectName: "Nabu Casa.Home Assistant Voice PE", projectVersion: "26.4.0",
  esphomeVersion: "2026.3.2", apiEncryptionSupported: true, apiEncryptionProvisionable: true };
function fixture({ legacy = false, retained = false, configDemotion = false, sendDemotion = false, handshakeError } = {}) {
  let factory, hook, live = true, time = 0;
  let record = retained ? { key: Buffer.alloc(32, 7).toString("base64"), id: "voice-test", serverName: "voice-test" } : undefined;
  let cfg = { other: { keep: true }, channels: { clawsat: { enabled: false, defaults: { keep: true }, devices: [] } } };
  const events = [];
  const api = { on(name, fn, opts) { assert.equal(name, "before_tool_call"); assert.deepEqual(opts.matcher, ["clawsat_setup"]); hook = fn; },
    registerTool(value, opts) { factory = value; assert.equal(opts.workspaceAccess, false); },
    runtime: { config: { async mutateConfigFile({ mutate, writeOptions }) {
      const draft = structuredClone(cfg); mutate(draft); if (configDemotion) live = false; writeOptions.assertCurrent(); cfg = draft; events.push("append");
    } } } };
  const store = { withKeyLock: async (_, fn) => fn(), loadKey: async () => record,
    saveKey: async (_, value) => { events.push("save"); record = value; if (sendDemotion) live = false; }, ensureKeyDurable: async () => {} };
  registerSetupAgent(api, { readConfig: async () => cfg, store: () => store, now: () => time,
    makeClient(options) { const verifier = options.psk === record?.key && !!record;
      return { isEncrypted: options.psk !== null, deviceInfo: () => ({ ...info, apiEncryptionProvisionable: !legacy }),
        capabilities: () => ({ voiceAssistant: { apiAudio: true } }),
        async connect() { if (handshakeError) throw Error(handshakeError); if (legacy && options.psk && !verifier) throw Object.assign(Error(), { code: "PEER_PLAINTEXT_DURING_NOISE" }); },
        disconnect() {}, async setNoiseEncryptionKey() { events.push("send"); return true; } };
    } });
  const ctx = { senderIsOwner: true, sessionKey: "test-session", requesterSenderId: "owner",
    assertInvocationCurrent() { if (!live) throw Error("revoked"); } };
  const tool = factory.create(ctx);
  const call = async (args, signal) => JSON.parse((await tool.execute("call", args, signal)).content[0].text);
  const approve = (args, owner = true) => hook({ toolName: "clawsat_setup", params: args }, { requester: { senderIsOwner: owner } });
  return { call, approve, factory, events, cfg: () => cfg, revoke: () => { live = false; }, expire: () => { time = 600001; }, record: () => record, toolFor: ctx => factory.create(ctx), changeConfig: fn => fn(cfg) };
}
async function plan(f) {
  const inspected = await f.call({ action: "inspect", host: "192.168.1.20" });
  assert.equal(inspected.identityTrust, "device-reported");
  return f.call({ action: "plan", inspectionId: inspected.inspectionId, location: "Test room",
    playbackHost: "192.168.1.10", playbackPort: 8744 });
}
test("owner factory, readonly discovery, native target approval and one-shot encrypted append", async () => {
  const f = fixture();
  assert.equal(f.factory.contextVersion, 2);
  assert.equal(f.factory.create({ senderIsOwner: false }), null);
  const p = await plan(f);
  assert.deepEqual(f.events, []);
  const args = { action: "apply", planId: p.planId };
  const approval = f.approve(args);
  assert.deepEqual(approval.requireApproval.allowedDecisions, ["allow-once", "deny"]);
  assert.match(approval.requireApproval.description, /192.168.1.20/);
  assert.equal((await f.call(args)).status, "added");
  assert.deepEqual(f.events, ["save", "send", "append"]);
  assert.equal(f.cfg().channels.clawsat.enabled, false);
  assert.deepEqual(f.cfg().other, { keep: true });
  assert.deepEqual(f.cfg().channels.clawsat.defaults, { keep: true });
  await assert.rejects(f.call(args), /expired|consumed|Unknown/);
});
test("denied or cancelled approvals do not execute; expiration and owner demotion refuse effects", async () => {
  const f = fixture(), p = await plan(f);
  const args = { action: "apply", planId: p.planId };
  assert.equal(f.approve(args, false).block, true);
  assert.deepEqual(f.events, []);
  const ac = new AbortController(); ac.abort();
  await assert.rejects(f.call(args, ac.signal));
  assert.deepEqual(f.events, []);
  f.expire();
  assert.equal(f.approve(args).block, true);
  await assert.rejects(f.call(args));
  const g = fixture(), q = await plan(g); g.revoke();
  await assert.rejects(g.call({ action: "apply", planId: q.planId }), /revoked/);
  assert.deepEqual(g.events, []);
});
test("legacy plan names plaintext risk and cannot change target or mode at apply", async () => {
  const f = fixture({ legacy: true }), p = await plan(f);
  assert.equal(p.mode, "legacy");
  assert.match(f.approve({ action: "apply", planId: p.planId }).requireApproval.description, /PLAINTEXT/);
  await assert.rejects(f.call({ action: "apply", planId: p.planId, host: "192.168.1.99" }), /Unexpected/);
  assert.deepEqual(f.events, []);
});

test("ordinary recovery is verify-only; explicit provisioning/reset reuse the same retained key", async () => {
  for (const recovery of ["verify", "retry-provisioning", "retry-after-reset"]) {
    const f = fixture({ retained: true }), key = f.record().key;
    const i = await f.call({ action: "inspect", host: "192.168.1.20", mac: "aabbccddeeff",
      id: "voice-test", serverName: "voice-test", recovery });
    const args = { action: "plan", inspectionId: i.inspectionId, location: "Test room", playbackHost: "192.168.1.10" };
    if (recovery === "retry-after-reset") await assert.rejects(f.call(args), /physical-reset/);
    const p = await f.call({ ...args, physicalResetConfirmed: recovery === "retry-after-reset" });
    assert.equal((await f.call({ action: "apply", planId: p.planId })).status, "added");
    assert.equal(f.record().key, key);
    assert.deepEqual(f.events, recovery === "verify" ? ["append"] : ["send", "append"]);
  }
});
test("no write downgrade on unknown handshake; authority revoked at send/config admission prevents that effect", async () => {
  const unknown = fixture({ handshakeError: "uncertain" });
  await assert.rejects(unknown.call({ action: "inspect", host: "192.168.1.20" }));
  assert.deepEqual(unknown.events, []);
  for (const option of ["sendDemotion", "configDemotion"]) {
    const f = fixture({ [option]: true }), p = await plan(f);
    await assert.rejects(f.call({ action: "apply", planId: p.planId }));
    assert.ok(!f.events.includes("append"));
    assert.equal(f.events.includes("send"), option === "configDemotion");
    assert.deepEqual(f.cfg().channels.clawsat.devices, []);
    assert.ok(f.record());
  }
});
test("errors cannot expose private SDK error strings in tool results", async () => {
  const f = fixture({ handshakeError: "synthetic-secret-must-not-leak" });
  await assert.rejects(f.call({ action: "inspect", host: "192.168.1.20" }), error =>
    !error.message.includes("synthetic-secret-must-not-leak"));
});

test("a changed device list is preserved and blocks pairing before credential creation", async () => {
  const f = fixture(), p = await plan(f);
  f.changeConfig(cfg => cfg.channels.clawsat.devices.push({
    id: "voice-test", host: "192.168.1.20", serverName: "voice-test", managedKeyMac: "aabbccddeeff",
  }));
  await assert.rejects(f.call({ action: "apply", planId: p.planId }), /existing device/);
  assert.deepEqual(f.events, []);
  assert.equal(f.cfg().channels.clawsat.devices.length, 1);
});
test("plans cannot be transplanted into another owner conversation or replayed concurrently", async () => {
  const f = fixture(), p = await plan(f);
  const other = f.toolFor({ senderIsOwner: true, sessionKey: "other-session", requesterSenderId: "owner",
    assertInvocationCurrent() {} });
  await assert.rejects(other.execute("other", { action: "apply", planId: p.planId }), /owner conversation/);
  const args = { action: "apply", planId: p.planId };
  const outcomes = await Promise.allSettled([f.call(args), f.call(args)]);
  assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
  assert.deepEqual(f.events, ["save", "send", "append"]);
});
