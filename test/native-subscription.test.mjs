import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { runNativeDevice } from "../src/native.mjs";

// Protocol fixture for ESPHome 2026.3.2:
// api.proto: subscribe_voice_assistant returns void;
// voice_assistant.cpp: client_subscription rejects a competing client by logging
// locally, with no wire reply. Only the owner receives voice requests.
function firmware(existingOwner) {
  let owner = existingOwner;
  return {
    subscribe(client) { if (!owner) owner = client; },
    wake() { owner?.emit?.("voiceAssistantRequest", { start: true }); },
    get owner() { return owner; },
  };
}

class Client extends EventEmitter {
  isEncrypted = true;
  constructor(remote) { super(); this.remote = remote; }
  on(name, fn) {
    super.on(name, fn);
    return { [Symbol.dispose]: () => this.off(name, fn) };
  }
  async connect() {}
  capabilities() { return { voiceAssistant: { apiAudio: true } }; }
  voiceAssistant = {
    subscribe: () => this.remote.subscribe(this),
    respondToRequest() {},
    sendEvent() {},
  };
  disconnect() { this.isEncrypted = false; this.emit("disconnect"); }
}

for (const occupied of [true, false]) {
  test("subscription requested is not an ownership acknowledgement: occupied=" + occupied, async () => {
    const otherOwner = occupied ? {} : undefined;
    const remote = firmware(otherOwner);
    const client = new Client(remote);
    const stop = new AbortController();
    const events = [];
    let ready;
    const connected = new Promise(resolve => { ready = resolve; });
    const job = runNativeDevice({
      device: { host: "127.0.0.1" }, psk: Buffer.alloc(32, 1).toString("base64"),
      signal: stop.signal, makeClient: () => client,
      runTurn() { assert.fail("no audio was captured"); },
      report(event, details) { events.push([event, details]); if (event === "device.connected") ready(); },
    });
    try {
      await connected;
      assert.deepEqual(events[0], ["device.connected", {
        transport: "noise", assistSubscription: "requested",
      }]);
      remote.wake();
      assert.equal(events.some(([event]) => event === "turn.started"), !occupied);
      assert.equal(remote.owner, occupied ? otherOwner : client, "never replace another Assist owner");
      assert.equal(events.some(([event]) => event === "device.voice_ready"), false);
    } finally { stop.abort(); await job; }
  });
}
