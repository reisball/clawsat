import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { runNativeDevice } from "../src/native.mjs";

class Connection extends EventEmitter {
  isEncrypted = true;
  subscriptions = 0;
  closed = false;
  voiceAssistant = { subscribe: () => { this.subscriptions++; } };
  on(event, listener) {
    super.on(event, listener);
    return { [Symbol.dispose]: () => this.off(event, listener) };
  }
  async connect() {}
  capabilities() { return { voiceAssistant: { apiAudio: true } }; }
  disconnect() { this.closed = true; this.emit("disconnect"); }
}

// Every connection, elapsed interval, and retry is synthetic; no network or sleep.
async function sessions(steps, { handshakeMs = 0, afterDisconnectMs = 0 } = {}) {
  const stop = new AbortController();
  const waits = [];
  const clients = [];
  let time = 0;
  let attempt = 0;
  let client;
  let step;
  await runNativeDevice({
    device: { host: "192.0.2.9" }, psk: Buffer.alloc(32, 1).toString("base64"),
    signal: stop.signal, now: () => time,
    makeClient() {
      step = steps[attempt++];
      assert.notEqual(step, undefined, "unexpected retry");
      client = new Connection();
      clients.push(client);
      client.connect = async () => { time += handshakeMs; };
      if (step === "failed") client.connect = async () => { throw new Error("synthetic"); };
      if (step === "refused") client.isEncrypted = false;
      return client;
    },
    report(event) {
      if (event === "device.disconnected") time += afterDisconnectMs;
      if (event === "device.connected") {
        time += step;
        client.emit("disconnect");
      }
    },
    async wait(ms, signal) {
      assert.equal(signal, stop.signal);
      waits.push(ms);
      time += ms;
      if (waits.length === steps.length) stop.abort();
    },
  });
  assert.equal(attempt, steps.length);
  for (const client of clients) {
    assert.equal(client.closed, true);
    assert.equal(client.listenerCount("disconnect"), 0);
  }
  return waits;
}

test("brief successful sessions increase reconnect delay to a repeated 30s cap", async () => {
  assert.deepEqual(await sessions(Array(9).fill(10)),
    [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000]);
});

test("only a session lasting at least 30s restores the initial delay", async () => {
  assert.deepEqual(await sessions([10, 29_999, 30_000, 10, 60_000, 10]),
    [1000, 2000, 1000, 2000, 1000, 2000]);
});

test("failed, refused, and brief connected attempts share one bounded retry progression", async () => {
  assert.deepEqual(await sessions(["failed", "refused", 10, "failed", 10, 30_000, "failed"]),
    [1000, 2000, 4000, 8000, 16000, 1000, 2000]);
});

test("concurrent devices keep independent retry state and stable recovery", async () => {
  const [unstable, recovered] = await Promise.all([
    sessions([10, 10, 10, 10]),
    sessions([10, 30_000, 10, 10]),
  ]);
  assert.deepEqual(unstable, [1000, 2000, 4000, 8000]);
  assert.deepEqual(recovered, [1000, 1000, 2000, 4000]);
});

test("handshake and post-disconnect time do not turn brief sessions into stable recovery", async () => {
  assert.deepEqual(await sessions([10, 10, 10], { handshakeMs: 60_000, afterDisconnectMs: 60_000 }),
    [1000, 2000, 4000]);
});

test("shutdown promptly interrupts the default reconnect timer", { timeout: 1000 }, async (t) => {
  const stop = new AbortController();
  t.after(() => stop.abort());
  let dropped;
  const disconnected = new Promise((resolve) => { dropped = resolve; });
  let attempts = 0;
  const client = new Connection();
  const job = runNativeDevice({
    device: { host: "192.0.2.9" }, psk: Buffer.alloc(32, 1).toString("base64"),
    signal: stop.signal,
    makeClient() { attempts++; return client; },
    report(event) {
      if (event === "device.connected") client.emit("disconnect");
      if (event === "device.disconnected") dropped();
    },
  });
  await disconnected;
  // Let finally and the default timer run before requesting shutdown.
  await new Promise((resolve) => setImmediate(resolve));
  stop.abort();
  await job;
  assert.equal(attempts, 1);
  assert.equal(client.closed, true);
  assert.equal(client.listenerCount("disconnect"), 0);
});

test("aborting one device's capped retry leaves its sibling running", { timeout: 2000 }, async (t) => {
  const stops = [new AbortController(), new AbortController()];
  t.after(() => stops.forEach((stop) => stop.abort()));
  const { setTimeout: delay } = await import("node:timers/promises");
  const attempts = [0, 0];
  const completed = [false, false];
  const ready = [];
  const jobs = stops.map((stop, index) => {
    let waiting;
    ready.push(new Promise((resolve) => { waiting = resolve; }));
    let time = 0;
    let client;
    return runNativeDevice({
      device: { host: "192.0.2." + (9 + index) }, psk: Buffer.alloc(32, 1).toString("base64"),
      signal: stop.signal, now: () => time,
      makeClient() { attempts[index]++; client = new Connection(); return client; },
      report(event) {
        if (event === "device.connected") { time += 10; client.emit("disconnect"); }
      },
      async wait(ms, signal) {
        assert.equal(signal, stop.signal);
        if (ms < 30_000) { time += ms; return; }
        waiting();
        await delay(ms, undefined, { signal });
      },
    }).then(() => { completed[index] = true; });
  });
  await Promise.all(ready);
  stops[0].abort();
  await jobs[0];
  assert.deepEqual(completed, [true, false]);
  assert.deepEqual(attempts, [6, 6]);
  stops[1].abort();
  await jobs[1];
  assert.deepEqual(attempts, [6, 6], "shutdown must not reconnect either device");
});
