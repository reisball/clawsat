import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { resolveMusicCast } from "../src/musiccast.mjs";
import { musicCastTransport } from "../src/musiccast-transport.mjs";
import { needsPlayback, resolveOutput, validOutputConfig } from "../src/outputs.mjs";
import { encodeMusicCastWav, startPlaybackServer } from "../src/playback.mjs";
import { pcmToWav } from "../src/pcm.mjs";

const config = { host: "192.168.1.50", volume: 30 };
const initial = { volume: 12, max_volume: 60, mute: false, input: "net_radio", power: "standby" };
const speech = { audio: pcmToWav(Buffer.alloc(32000)), fileExtension: ".wav" };
const signal = new AbortController().signal;

test("settings belong to exactly one registered provider", () => {
  const valid = device => validOutputConfig({ devices: [device] });
  const externalAudio = { url: "https://receiver.invalid/play" };
  const device = { output: "musiccast", musiccast: config };
  assert.ok(valid(device));
  assert.ok(needsPlayback(device));
  assert.ok(needsPlayback({}));
  assert.equal(resolveOutput({}).id, "voice_pe");
  assert.ok(!needsPlayback({ output: "http" }));
  assert.ok(valid({ ...device, musiccast: { host: "10.1.2.3", zone: "main", avTransportPort: 49154 } }));
  for (const bad of [{ host: "example.com" }, { host: "127.0.0.1" }, { host: "8.8.8.8" },
    { host: "0.0.0.0" }, { volume: 0 }, { volume: 61 }, { volume: 1.5 }, { zone: "zone2" },
    { avTransportPort: 65536 }, { avTransportPort: 0 }, { unknown: true }]) {
    assert.ok(!valid({ ...device, musiccast: { ...config, ...bad } }));
  }
  for (const bad of [{ output: null }, { output: "unknown" }, { output: "musiccast" },
    { ...device, externalAudio }, { output: "http", externalAudio, musiccast: config }, { musiccast: config }]) {
    assert.ok(!valid(bad));
  }
  assert.throws(() => resolveOutput({ output: "unknown" }));
});

test("MusicCast converts at most 30 seconds to 48 kHz stereo WAV", async () => {
  const audio = pcmToWav(Buffer.alloc(30 * 32000));
  const wav = await encodeMusicCastWav({ ...speech, audio });
  assert.equal(wav.length, 44 + 30 * 192000);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt32LE(28), 192000);
  assert.equal(wav.readUInt16LE(32), 4);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  const longer = Buffer.concat([wav, Buffer.alloc(4)]);
  longer.writeUInt32LE(longer.length - 8, 4);
  longer.writeUInt32LE(longer.length - 44, 40);
  await assert.rejects(encodeMusicCastWav({ ...speech, audio: longer }), /exceeds audio limit/);
});

test("loopback Yamaha and DLNA renderer fetch the clip, finish once and restore settings", async t => {
  const status = { ...initial };
  const writes = [], commands = [], states = ["STOPPED", "PLAYING", "STOPPED"];
  let url, metadata, bytes, peer;
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (pathname.startsWith("/YamahaExtendedControl/v1/")) {
      const field = { setPower: "power", setInput: "input", setVolume: "volume" }[pathname.split("/").pop()];
      if (field) {
        writes.push(req.url.split("/").pop());
        status[field] = field === "volume" ? Number(searchParams.get(field)) : searchParams.get(field);
      }
      res.end(JSON.stringify({ response_code: 0, ...status, role: "none", playback: "stop" }));
      return;
    }
    const action = req.headers.soapaction?.match(/#(\w+)"/)?.[1];
    if (pathname !== "/AVTransport/ctrl" || !action || req.method !== "POST") return res.writeHead(400).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    commands.push(action);
    if (action === "SetAVTransportURI") {
      url = body.match(/<CurrentURI>([^<]+)/)?.[1];
      metadata = body;
    }
    if (action === "Play" && url) bytes = Buffer.from(await (await fetch(url)).arrayBuffer());
    const state = action === "GetTransportInfo" ? "<CurrentTransportState>" + states.shift() + "</CurrentTransportState>" : "";
    res.end("<u:" + action + "Response>" + state + "</u:" + action + "Response>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const playback = await startPlaybackServer({ host: "127.0.0.1", port: 0 });
  t.after(() => playback.close());
  const port = server.address().port;
  const speaker = musicCastTransport({ host: "127.0.0.1", avTransportPort: port }, port);
  const output = resolveMusicCast(config, { speaker, wait: async () => {} });
  const result = await output.play(speech, signal, {
    publish(audio, address) { peer = address; return playback.publish(audio, "127.0.0.1"); },
  });
  assert.deepEqual(result, { state: "completed", success: true });
  assert.equal(peer, config.host);
  assert.equal(bytes.length, 192044);
  assert.match(metadata, /&lt;DIDL-Lite/);
  assert.match(metadata, /duration=&quot;0:00:01.000&quot;/);
  assert.deepEqual(commands, ["SetAVTransportURI", "Play", "GetTransportInfo", "GetTransportInfo", "GetTransportInfo"]);
  assert.deepEqual(writes, ["setPower?power=on", "setInput?input=server&mode=autoplay_disabled", "setVolume?volume=30",
    "setVolume?volume=12", "setInput?input=net_radio&mode=autoplay_disabled", "setPower?power=standby"]);
  assert.deepEqual(status, initial);
  assert.equal((await fetch(url)).status, 404);
});

function fixture(overrides = {}, options = {}) {
  const changes = [];
  const status = { ...initial };
  const speaker = {
    status: () => ({ ...status }), role: () => "none", playback: () => "stop",
    power(value) { changes.push(value); status.power = value; },
    input(value) { changes.push(value); status.input = value; },
    volume(value) { changes.push(value); status.volume = value; },
    setClip() { changes.push("clip"); }, play() { changes.push("play"); },
    stop(s) { s.throwIfAborted(); changes.push("stop"); },
    ...overrides,
  };
  const playback = { publish() { return { url: "temporary", revoke() { changes.push("revoke"); } }; } };
  const output = resolveMusicCast(config, { speaker, encode: async () => Buffer.alloc(48), wait: async () => {}, ...options });
  return { changes, status, run: (s = signal) => output.play(speech, s, playback) };
}

test("grouped, busy, muted and incompatible speakers receive no writes", async () => {
  for (const [overrides, reason] of [[{ role: () => "client" }, "grouped"], [{ role: () => "server" }, "grouped"],
    [{ playback: () => "play" }, "busy"], [{ playback: () => "pause" }, "busy"],
    [{ status: () => ({ ...initial, power: "on", input: "aux" }) }, "busy"],
    [{ status: () => ({ ...initial, mute: true }) }, "muted"],
    [{ status: () => ({ ...initial, max_volume: 20 }) }, "unsupported-speaker"]]) {
    const fx = fixture(overrides);
    assert.deepEqual(await fx.run(), { success: false, state: "failed", errorCode: reason });
    assert.deepEqual(fx.changes, []);
  }
});

test("abort stops playback with a fresh signal, revokes and restores before releasing the speaker", async () => {
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const fx = fixture({ state(s) { ready.resolve(); return delay(5000, "PLAYING", { signal: s }); } });
  const pending = fx.run(controller.signal);
  await ready.promise;
  assert.equal((await fixture().run()).errorCode, "busy");
  controller.abort();
  assert.deepEqual(await pending, { success: false, state: "outcome_unknown", errorCode: "cancelled" });
  assert.deepEqual(fx.changes, ["on", "server", "clip", 30, "play", "revoke", "stop", 12, "net_radio", "standby"]);
  assert.deepEqual(fx.status, initial);
  assert.equal((await fixture({ role: () => "client" }).run()).errorCode, "grouped");
});

test("lost responses are never replayed and a failed restore does not block the rest", async () => {
  const fx = fixture({
    play() { throw new Error("private response"); },
    stop() { throw new Error("private URL"); },
  });
  assert.deepEqual(await fx.run(), { success: false, state: "outcome_unknown", errorCode: "restore" });
  assert.deepEqual(fx.status, initial);
  assert.deepEqual(fx.changes.slice(-4), ["revoke", 12, "net_radio", "standby"]);
  const failed = fixture({ setClip() { throw new Error("private URL"); } });
  assert.deepEqual(await failed.run(), { success: false, state: "failed", errorCode: "transport" });
  assert.deepEqual(failed.changes, ["on", "server", "revoke", "net_radio", "standby"]);
});

test("transport state alone cannot confirm that this speaker fetched the reply", async () => {
  const states = ["PLAYING", "STOPPED"];
  const fx = fixture({ state: () => states.shift() });
  assert.deepEqual(await fx.run(), { success: false, state: "outcome_unknown", errorCode: "no-download" });
  assert.deepEqual(fx.status, initial);
});

test("STOPPED without PLAYING times out instead of claiming completion", async () => {
  const fx = fixture({ state: () => "STOPPED" }, { timeoutMs: 40, pollMs: 5, wait: (_, value, opts) => delay(1, value, opts) });
  assert.deepEqual(await fx.run(), { success: false, state: "outcome_unknown", errorCode: "timeout" });
  assert.deepEqual(fx.status, initial);
});

test("omitting volume keeps the speaker level and an idle server source unchanged", async () => {
  const states = ["PLAYING", "STOPPED"];
  const changes = [];
  const speaker = {
    status: () => ({ ...initial, power: "on", input: "server" }),
    role: () => "none", playback: () => "stop", state: () => states.shift(),
    setClip() { changes.push("clip"); }, play() { changes.push("play"); },
  };
  const output = resolveMusicCast({ host: config.host }, { speaker, encode: async () => Buffer.alloc(48), pollMs: 1 });
  const result = await output.play(speech, signal, {
    publish() { return { url: "temporary", fetched: true, revoke() { changes.push("revoke"); } }; },
  });
  assert.equal(result.state, "completed");
  assert.deepEqual(changes, ["clip", "play", "revoke"]);
});

test("Yamaha errors, oversized replies, redirects and SOAP faults fail closed", async t => {
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    if (calls === 1) return res.end('{"response_code":4}');
    if (calls === 2) return res.end('{"response_code":0,"data":"' + "x".repeat(65536) + '"}');
    if (calls === 3) return res.writeHead(302, { Location: "/redirected" }).end();
    res.end("<s:Fault><message>PlayResponse</message></s:Fault>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const port = server.address().port;
  const speaker = musicCastTransport({ host: "127.0.0.1", avTransportPort: port }, port);
  await assert.rejects(speaker.status(signal), /rejected command/);
  await assert.rejects(speaker.status(signal), /too large/);
  await assert.rejects(speaker.status(signal), /request failed/);
  await assert.rejects(speaker.play(signal), /Transport request failed/);
  assert.equal(calls, 4);
});
