import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { runNativeDevice } from "../src/native.mjs";

class Connection extends EventEmitter {
  frames = [];
  constructor(encrypted = true, apiAudio = true) {
    super();
    this.isEncrypted = encrypted;
    this.apiAudio = apiAudio;
  }
  on(name, fn) {
    super.on(name, fn);
    return { [Symbol.dispose]: () => this.off(name, fn) };
  }
  async connect() {}
  capabilities() { return { voiceAssistant: { apiAudio: this.apiAudio } }; }
  voiceAssistant = {
    subscribe: () => this.frames.push("subscribe"),
  };
  disconnect() { this.isEncrypted = false; this.emit("disconnect"); }
}

for (const [label, encrypted, apiAudio] of [
  ["unencrypted", false, true], ["missing API audio", true, false],
]) {
  test("recovers after refusing " + label, { timeout: 5000 }, async () => {
    const stop = new AbortController();
    const refused = new Connection(encrypted, apiAudio);
    const valid = new Connection();
    const clients = [refused, valid];
    const events = [];
    let attempts = 0;
    await runNativeDevice({
      device: { host: "127.0.0.1" }, psk: Buffer.alloc(32, 1).toString("base64"),
      signal: stop.signal,
      makeClient() { return clients[attempts++]; },
      report(event) { events.push(event); if (event === "device.connected") stop.abort(); },
    });
    assert.equal(attempts, 2, "refusal must not permanently stop this device");
    assert.deepEqual(refused.frames, [], "refused transports must never subscribe");
    assert.deepEqual(valid.frames, ["subscribe"]);
    assert.equal(events.filter(x => x === "device.refused").length, 1);
    assert.equal(events.filter(x => x === "device.connected").length, 1);
  });
}

test("shutdown interrupts retry after refusal", { timeout: 2000 }, async () => {
  const stop = new AbortController();
  const client = new Connection(false);
  let attempts = 0;
  await runNativeDevice({
    device: { host: "127.0.0.1" }, psk: Buffer.alloc(32, 1).toString("base64"),
    signal: stop.signal, makeClient() { attempts++; return client; },
    report(event) { if (event === "device.refused") stop.abort(); },
  });
  assert.equal(attempts, 1);
  assert.deepEqual(client.frames, []);
});

test("refusal and recovery do not interrupt a connected sibling", { timeout: 5000 }, async () => {
  const stop = new AbortController();
  const first = new Connection(false);
  const recovered = new Connection();
  const sibling = new Connection();
  let attempts = 0;
  let siblingConnected = false;
  const common = { psk: Buffer.alloc(32, 1).toString("base64"), signal: stop.signal };
  await Promise.all([
    runNativeDevice({
      ...common, device: { host: "127.0.0.1" },
      makeClient: () => attempts++ === 0 ? first : recovered,
      report(event) {
        if (event === "device.connected") {
          assert.equal(siblingConnected, true);
          assert.equal(sibling.isEncrypted, true);
          stop.abort();
        }
      },
    }),
    runNativeDevice({
      ...common, device: { host: "127.0.0.2" }, makeClient: () => sibling,
      report(event) { if (event === "device.connected") siblingConnected = true; },
    }),
  ]);
  assert.deepEqual(first.frames, []);
  assert.deepEqual(recovered.frames, ["subscribe"]);
  assert.deepEqual(sibling.frames, ["subscribe"]);
});
