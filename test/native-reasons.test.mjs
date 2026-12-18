import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
  ConnectionError, ConnectionLostError, ConnectionRefusedError, ConnectionTimeoutError, createESPHomeHandshake,
  EncryptionKeyInvalidError, EncryptionKeyMissingError, EncryptionRequiredError, EspHomeClient,
  NoiseHandshakeError, PeerClosedDuringNoiseError,
  NegotiationFailedError, UnsupportedCapabilityError,
} from "esphome-client";
import { MockTransport, pushHandshake } from "esphome-client/testing";
import { connectionReason } from "../src/connection-reason.mjs";
import { runNativeDevice } from "../src/native.mjs";

const privateText = "secret-PSK transcript 192.0.2.42 private-host";
const errno = (code) => Object.assign(new Error(privateText), { code, address: "192.0.2.42" });
const transport = (cause) => new ConnectionRefusedError(privateText, cause.code ?? "ECONNERR", { cause });
const wrapped = (cause) => new ConnectionError(privateText, "CONNECT_FAILED", { cause });
const cyclic = wrapped();
cyclic.cause = cyclic;
let deep = errno("ETIMEDOUT");
for (let i = 0; i < 10; i++) deep = wrapped(deep);
const unreadable = new Error(privateText);
Object.defineProperty(unreadable, "code", { get() { throw new Error(privateText); } });

const overriddenMap = new AggregateError([errno("ECONNREFUSED")], privateText);
overriddenMap.errors.map = Array.prototype.slice;
const overriddenMethods = new AggregateError([errno("ETIMEDOUT"), errno("ETIMEDOUT")], privateText);
for (const method of ["map", "every", Symbol.iterator]) {
  overriddenMethods.errors[method] = () => { throw new Error(privateText); };
}
const sparseLeading = new AggregateError([errno("ECONNREFUSED"), errno("ECONNREFUSED")], privateText);
delete sparseLeading.errors[0];
const sparseTrailing = new AggregateError([errno("ECONNREFUSED"), errno("ECONNREFUSED")], privateText);
delete sparseTrailing.errors[1];
const sparseEmpty = new AggregateError([errno("ECONNREFUSED")], privateText);
delete sparseEmpty.errors[0];

const cases = [
  ["overridden map cannot return upstream error", overriddenMap, "connection-refused"],
  ["overridden array methods are not invoked", overriddenMethods, "connection-timeout"],
  ["sparse leading aggregate", sparseLeading, "unknown"],
  ["sparse trailing aggregate", sparseTrailing, "unknown"],
  ["sparse empty aggregate", sparseEmpty, "unknown"],
  ["TCP refusal", transport(errno("ECONNREFUSED")), "connection-refused"],
  ["TCP timeout", transport(errno("ETIMEDOUT")), "connection-timeout"],
  ["typed timeout", new ConnectionTimeoutError(privateText), "connection-timeout"],
  ["SDK signal timeout", new DOMException(privateText, "TimeoutError"), "connection-timeout"],
  ["wrapped timeout", wrapped(new DOMException(privateText, "TimeoutError")), "connection-timeout"],
  ["host unreachable", transport(errno("EHOSTUNREACH")), "connection-unreachable"],
  ["network unreachable", transport(errno("ENETUNREACH")), "connection-unreachable"],
  ["DNS missing", transport(errno("ENOTFOUND")), "name-resolution-failed"],
  ["DNS temporary", transport(errno("EAI_AGAIN")), "name-resolution-failed"],
  ["Node aggregate with top-level errno", transport(Object.assign(new AggregateError([
    errno("ECONNREFUSED"), errno("ECONNREFUSED"),
  ], privateText), { code: "ECONNREFUSED" })), "connection-refused"],
  ["Node aggregate through SDK transport", transport(new AggregateError([
    errno("ECONNREFUSED"), errno("ECONNREFUSED"),
  ], privateText)), "connection-refused"],
  ["mixed Node aggregate with top-level errno", transport(Object.assign(new AggregateError([
    errno("ECONNREFUSED"), errno("ETIMEDOUT"),
  ], privateText), { code: "ECONNREFUSED" })), "unknown"],
  ["mixed aggregate", transport(new AggregateError([
    errno("ECONNREFUSED"), errno("ETIMEDOUT"),
  ], privateText)), "unknown"],
  ["unknown aggregate member", transport(new AggregateError([
    errno("ECONNREFUSED"), errno("PRIVATE_CODE"),
  ], privateText)), "unknown"],
  ["empty aggregate", transport(new AggregateError([], privateText)), "unknown"],
  ["connection lost cause", new ConnectionLostError(privateText, "CONNECTION_LOST", {
    cause: transport(errno("ENETUNREACH")),
  }), "connection-unreachable"],
  ["key rejected", new EncryptionKeyInvalidError(privateText, "NOISE_HANDSHAKE_FAILED"), "noise-auth-failed"],
  ["missing key", new EncryptionKeyMissingError(privateText), "encryption-required"],
  ["encryption required", new EncryptionRequiredError(privateText), "encryption-required"],
  ["bad key format", new EncryptionKeyInvalidError(privateText, "INVALID_PSK_LENGTH"), "encryption-key-invalid"],
  ["AEAD authentication", new NoiseHandshakeError(privateText, "AUTH_FAILED"), "noise-auth-failed"],
  ["hostname", new NoiseHandshakeError(privateText, "SERVER_NAME_MISMATCH"), "hostname-mismatch"],
  ["Noise version", new NoiseHandshakeError(privateText, "UNSUPPORTED_TOKEN"), "unsupported-protocol"],
  ["API version", new NegotiationFailedError(privateText, "API_MAJOR_OUT_OF_RANGE"), "unsupported-protocol"],
  ["capability", new UnsupportedCapabilityError(privateText), "unsupported-capability"],
  ["unexposed owner refusal", undefined, "unknown"],
  ["peer closed is not bad key", new PeerClosedDuringNoiseError(privateText, "PEER_CLOSED_NOISE"), "unknown"],
  ["protocol rejection is not bad key", new NoiseHandshakeError(privateText, "HANDSHAKE_REJECTED"), "unknown"],
  ["unknown future SDK code", new NoiseHandshakeError(privateText, "PRIVATE_CODE"), "unknown"],
  ["unknown transport code", transport(errno(privateText)), "unknown"],
  ["unknown object", { message: privateText, name: "TimeoutError", code: privateText }, "unknown"],
  ["spoofed class name", Object.assign(new Error(privateText), { name: "ConnectionTimeoutError" }), "unknown"],
  ["raw text", privateText, "unknown"],
  ["arbitrary cause is not SDK wrapper", new Error(privateText, { cause: errno("ETIMEDOUT") }), "unknown"],
  ["cyclic cause", cyclic, "unknown"],
  ["deep cause", deep, "unknown"],
  ["oversized aggregate", transport(new AggregateError(
    Array.from({ length: 17 }, () => errno("ECONNREFUSED")), privateText,
  )), "unknown"],
  ["unreadable error field", unreadable, "unknown"],
];

class Client extends EventEmitter {
  isEncrypted = true;
  on(event, fn) { super.on(event, fn); return { [Symbol.dispose]: () => this.off(event, fn) }; }
  capabilities() { return { voiceAssistant: { apiAudio: true } }; }
  disconnect() { this.emit("disconnect"); }
}

for (const phase of ["connect", "subscribe"]) {
  for (const [label, error, reason] of cases) {
    test(phase + " safe reason: " + label, async () => {
      const stop = new AbortController();
      const client = new Client();
      client.connect = async () => { if (phase === "connect") throw error; };
      client.voiceAssistant = { subscribe() { throw error; } };
      const events = [];
      await runNativeDevice({
        device: { id: "lab-voice", host: "192.0.2.42", serverName: "private-host" },
        psk: Buffer.alloc(32, 1).toString("base64"), signal: stop.signal, makeClient: () => client,
        report(event, details) { events.push([event, details]); stop.abort(); },
      });
      assert.deepEqual(events, [["device.connect_failed", { reason }]]);
      assert.equal(JSON.stringify(events).includes(privateText), false);
      assert.equal(client.listenerCount("disconnect"), 0);
    });
  }
}

for (const [encrypted, apiAudio, reason] of [
  [false, true, "encryption-required"], [true, false, "unsupported-capability"],
]) {
  test("refusal retains outcome and adds safe reason: " + reason, async () => {
    const stop = new AbortController();
    const client = new Client();
    client.isEncrypted = encrypted;
    client.connect = async () => {};
    client.capabilities = () => ({ voiceAssistant: { apiAudio } });
    client.voiceAssistant = { subscribe() { assert.fail("refused client subscribed"); } };
    const events = [];
    await runNativeDevice({
      device: { host: "192.0.2.42" }, psk: Buffer.alloc(32, 1).toString("base64"),
      signal: stop.signal, makeClient: () => client,
      report(event, details) { events.push([event, details]); stop.abort(); },
    });
    assert.deepEqual(events, [["device.refused", {
      outcome: "encrypted-api-audio-required", reason,
    }]]);
  });
}

test("shutdown does not log the cancellation reason", async () => {
  const stop = new AbortController();
  const client = new Client();
  client.connect = async () => { stop.abort(privateText); throw stop.signal.reason; };
  await runNativeDevice({
    device: { host: "192.0.2.42" }, psk: Buffer.alloc(32, 1).toString("base64"),
    signal: stop.signal, makeClient: () => client,
    report() { assert.fail("shutdown logged a failure"); },
  });
});

// Test-only access to the pinned installed SDK's actual transport implementation:
// the public client transportFactory passes its options through to Transport.open.
// A socket stub emits only a connect error; it never opens a network connection.
const { Transport } = await import(new URL("./transport.js", import.meta.resolve("esphome-client")));
for (const [label, codes, expected] of [
  ["timeout-first mixed", ["ETIMEDOUT", "ECONNREFUSED"], "unknown"],
  ["refused-first mixed", ["ECONNREFUSED", "ETIMEDOUT"], "unknown"],
  ["all timeout", ["ETIMEDOUT", "ETIMEDOUT"], "connection-timeout"],
  ["all refused", ["ECONNREFUSED", "ECONNREFUSED"], "connection-refused"],
]) {
  test("installed SDK socket aggregate: " + label, async () => {
    const aggregate = Object.assign(new AggregateError(codes.map(errno), privateText), { code: codes[0] });
    const socket = new EventEmitter();
    socket.destroy = () => { socket.destroyed = true; return socket; };
    const client = new EspHomeClient({
      host: "192.0.2.42", psk: Buffer.alloc(32, 1).toString("base64"), reconnect: false,
      logger: { debug() {}, error() {}, info() {}, warn() {} },
      transportFactory: (options) => Transport.open({ ...options, socketFactory() {
        queueMicrotask(() => socket.emit("error", aggregate));
        return socket;
      } }),
    });
    try {
      await assert.rejects(client.connect(), (error) => {
        assert.ok(error instanceof (codes[0] === "ETIMEDOUT" ? ConnectionTimeoutError : ConnectionRefusedError));
        assert.equal(error.cause, aggregate);
        assert.equal(connectionReason(error), expected);
        assert.equal(typeof connectionReason(error), "string");
        return true;
      });
    } finally { client.disconnect(); }
    assert.equal(socket.destroyed, true);
  });
}


test("installed SDK unknown payload never reaches console alongside a safe failure event", async (t) => {
  const consoleCalls = [];
  for (const method of ["debug", "error", "info", "log", "warn"]) {
    t.mock.method(console, method, (...args) => { consoleCalls.push([method, ...args]); });
  }
  const psk = Buffer.alloc(32, 1).toString("base64");
  const stop = new AbortController();
  const transport = new MockTransport();
  const server = createESPHomeHandshake({ role: "responder", psk: Buffer.from(psk, "base64"),
    logger: { debug() {}, error() {}, info() {}, warn() {} } });
  const send = transport.sendNoiseHandshakeFrame.bind(transport);
  transport.sendNoiseHandshakeFrame = async (frame) => {
    await send(frame);
    if (!frame.length) {
      transport.pushNoiseHandshakeFrame(Buffer.concat([Buffer.from([1]), Buffer.from("private-host\0")]));
    } else {
      server.readMessage(frame.subarray(1));
      transport.pushNoiseHandshakeFrame(Buffer.concat([Buffer.from([0]), server.writeMessage()]));
    }
  };
  pushHandshake(transport);
  const events = [];
  let received = 0;
  try {
    await runNativeDevice({
      device: { host: "192.0.2.42", serverName: "private-host" }, psk, signal: stop.signal,
      makeClient(options) {
        // Forward runtime options unchanged, especially logger: never silence the
        // client in the fixture, which would mask a regression in the real path.
        const client = new EspHomeClient({ ...options, transportFactory: () => transport });
        client.on("message", ({ type }) => { if (type === 65535) received++; });
        const connect = client.connect.bind(client);
        client.connect = async (input) => {
          await connect(input);
          assert.equal(client.isEncrypted, true);
          transport.pushInbound(65535, Buffer.from(privateText));
          await transport.whenIdle();
          throw new ConnectionTimeoutError(privateText);
        };
        return client;
      },
      report(event, details) { events.push([event, details]); stop.abort(); },
    });
  } finally {
    stop.abort();
    server.destroy();
    t.mock.restoreAll();
  }
  assert.equal(received, 1, "real SDK unknown-message handler consumed the private frame");
  assert.deepEqual(events, [["device.connect_failed", { reason: "connection-timeout" }]]);
  assert.deepEqual(consoleCalls, [], "SDK must not emit raw payloads, errors or addresses to console");
});

test("shared aggregate subtrees have a total classification budget", () => {
  let reads = 0;
  const leaf = new Error(privateText);
  Object.defineProperty(leaf, "code", { get() { reads++; return "ECONNREFUSED"; } });
  let shared = leaf;
  for (let i = 0; i < 4; i++) shared = new AggregateError(Array(16).fill(shared), privateText);
  const reason = connectionReason(shared);
  assert.ok(reads <= 128, "five distinct objects must not cause 65536 leaf classifications");
  assert.equal(reason, "unknown");
  assert.equal(connectionReason(new AggregateError([leaf, leaf], privateText)), "connection-refused");
});
