import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { VoiceAssistantEvent } from "esphome-client";
import { attachSatellite } from "../src/satellite.mjs";
import { runNativeDevice } from "../src/native.mjs";
import { runOpenClawVoiceTurn } from "../src/openclaw-turn.mjs";
import { encodeAnnouncement, startPlaybackServer } from "../src/playback.mjs";
import { pcmToWav } from "../src/pcm.mjs";

class Device extends EventEmitter {
  isEncrypted = true;
  frames = [];
  voiceAssistant = {
    respondToRequest: () => this.frames.push(["ACK"]),
    subscribe: (flag) => this.frames.push(["SUBSCRIBE", flag]),
    sendEvent: (number, fields) => this.frames.push([
      Object.keys(VoiceAssistantEvent).find((key) => VoiceAssistantEvent[key] === number),
      Object.fromEntries(fields.map(({ name, value }) => [name, value])),
    ]),
  };
  on(name, fn) {
    super.on(name, fn);
    return { [Symbol.dispose]: () => this.off(name, fn) };
  }
  async connect() {}
  capabilities() { return { voiceAssistant: { apiAudio: true } }; }
  disconnect() { this.isEncrypted = false; this.emit("disconnect"); }
  start(conversationId) { this.emit("voiceAssistantRequest", { start: true, conversationId }); }
  capture() {
    const data = Buffer.alloc(3200);
    for (let i = 0; i < data.length; i += 2) data.writeInt16LE(3000, i);
    this.emit("voiceAssistantAudio", { data });
    this.emit("voiceAssistantAudio", { data: Buffer.alloc(22400) });
  }
}

test("synthetic Native API wake and follow-up speak through HTTP in the same SDK route", async (t) => {
  const playback = await startPlaybackServer({ host: "127.0.0.1", port: 0 });
  const stop = new AbortController();
  const device = new Device();
  let resolveEvent;
  const event = () => new Promise((resolve) => { resolveEvent = resolve; });
  const ready = event();
  const calls = [];
  const accountId = "default";
  const route = { accountId, channel: "clawsat", agentId: "canary", sessionKey: "agent:canary:clawsat:default:direct:test" };
  const runtime = {
    mediaUnderstanding: { async transcribeAudioFile({ filePath }) {
      const { readFile } = await import("node:fs/promises");
      const wav = await readFile(filePath);
      assert.equal(wav.readUInt32LE(24), 16000);
      assert.equal(wav.readInt16LE(44), 3000);
      calls.push("stt");
      return { text: "wake fixture" };
    } },
    channel: { inbound: { async dispatch({ ctxPayload, delivery, route: actual }) {
      assert.equal(actual.sessionKey, route.sessionKey);
      assert.equal(ctxPayload.CommandInterpretationSuppressed, true);
      calls.push(actual.sessionKey);
      await delivery.deliver({ text: "synthetic reply" }, { kind: "final" });
      return { dispatched: true, admission: { kind: "dispatch" } };
    } } },
  };
  const job = runNativeDevice({
    device: { host: "127.0.0.1", followUp: true }, psk: Buffer.alloc(32).toString("base64"), signal: stop.signal,
    makeClient(options) { assert.equal(options.reconnect, false); return device; },
    playback, encode: encodeAnnouncement,
    report(name, { outcome }) { if (name === "turn.ended" || name === "device.connected") resolveEvent([name, outcome]); },
    runTurn({ pcm, signal, onTranscript }) {
      return runOpenClawVoiceTurn({
        api: { config: {}, runtime }, accountId, route, ctxPayload: { SessionKey: route.sessionKey },
        pcm, signal, onTranscript,
        async synthesizeSpeech({ text }) {
          calls.push(text);
          return { success: true, audioBuffer: pcmToWav(Buffer.alloc(6400)), outputFormat: "wav", fileExtension: ".wav" };
        },
      });
    },
  });
  t.after(async () => { stop.abort(); await job; await playback.close(); });
  assert.deepEqual(await ready, ["device.connected", undefined]);
  assert.deepEqual(device.frames[0], ["SUBSCRIBE", 1]);
  const first = event();
  device.start();
  device.start();
  device.capture();
  assert.deepEqual(await first, ["turn.ended", "sent"]);
  const firstFrames = device.frames.splice(1);
  assert.deepEqual(firstFrames.map(([name]) => name), [
    "ACK", "RUN_START", "STT_VAD_START", "STT_START", "STT_VAD_END", "STT_END", "INTENT_START",
    "INTENT_END", "TTS_START", "TTS_END", "RUN_END",
  ]);
  const firstUrl = firstFrames[9][1].url;
  assert.equal((await (await fetch(firstUrl)).text()).slice(0, 4), "RIFF");
  const intent = firstFrames[7][1];
  assert.equal(intent.continue_conversation, "1");
  const follow = event();
  device.start(intent.conversation_id);
  device.capture();
  assert.deepEqual(await follow, ["turn.ended", "sent"]);
  assert.equal(device.frames.find(([name]) => name === "INTENT_END")[1].continue_conversation, "0");
  assert.equal((await fetch(firstUrl)).status, 404);
  assert.deepEqual(calls, ["stt", route.sessionKey, "synthetic reply", "stt", route.sessionKey, "synthetic reply"]);
});

test("disconnect aborts a pending turn; late provider output cannot trigger playback", async () => {
  const device = new Device();
  let resolve;
  let signal;
  const detach = attachSatellite({
    client: device, events: VoiceAssistantEvent,
    runTurn(params) { signal = params.signal; return new Promise((done) => { resolve = done; }); },
    encode() { assert.fail("should not encode stale speech"); },
  });
  device.start();
  device.capture();
  detach();
  assert.equal(signal.aborted, true);
  resolve({ kind: "audio" });
  await setImmediate();
  assert.equal(device.frames.some(([name]) => name === "TTS_END"), false);
});

test("plaintext fallback never subscribes", async () => {
  const client = new Device();
  client.isEncrypted = false;
  const stop = new AbortController();
  await runNativeDevice({
    device: { host: "127.0.0.1" }, psk: Buffer.alloc(32).toString("base64"),
    signal: stop.signal, makeClient: () => client,
    report(event) { if (event === "device.refused") stop.abort(); },
  });
  assert.deepEqual(client.frames, []);
});

test("provider failure ends Assist without scripting a second playback", async () => {
  const client = new Device();
  const detach = attachSatellite({
    client, events: VoiceAssistantEvent,
    async runTurn() { throw new Error("private upstream content"); },
  });
  client.start();
  client.capture();
  await setImmediate();
  assert.deepEqual(client.frames.slice(-2).map(([name]) => name), ["ERROR", "RUN_END"]);
  assert.equal(JSON.stringify(client.frames).includes("private upstream content"), false);
  detach();
});

test("per-device RMS threshold and minimum duration retain quiet brief speech but reject noise", async () => {
  const voice = Buffer.alloc(640);
  for (let i = 0; i < voice.length; i += 2) voice.writeInt16LE(200, i);
  const noise = Buffer.alloc(640);
  for (let i = 0; i < noise.length; i += 2) noise.writeInt16LE(50, i);
  for (const [settings, data, accepted] of [
    [{}, voice, false],
    [{ rmsThreshold: 100 }, voice, false],
    [{ minSpeechMs: 20 }, voice, false],
    [{ minSpeechMs: 20, rmsThreshold: 100 }, noise, false],
    [{ minSpeechMs: 20, rmsThreshold: 100 }, voice, true],
  ]) {
    const client = new Device();
    let calls = 0;
    const detach = attachSatellite({
      client, events: VoiceAssistantEvent, ...settings,
      async runTurn() { calls++; return { kind: "empty" }; },
    });
    client.start();
    client.emit("voiceAssistantAudio", { data });
    assert.equal(calls, 0, "speech alone does not end capture");
    client.emit("voiceAssistantAudio", { data: Buffer.alloc(22400) });
    assert.equal(calls, Number(accepted), "quiet after accepted speech ends capture");
    if (!accepted) client.emit("voiceAssistantAudio", { data: Buffer.alloc(0), last: true });
    await setImmediate();
    assert.equal(calls, Number(accepted), "end-of-stream cannot admit insufficient speech");
    detach();
  }
});

test("HTTP output ends Assist once without a local clip or fallback", async (t) => {
  for (const mode of ["completed", "failed", "outcome_unknown"]) {
    await t.test(mode, async () => {
      const device = new Device();
      let encoded = 0;
      let published = 0;
      let externalCalls = 0;
      let finish;
      const ended = new Promise((resolve) => { finish = resolve; });
      let release;
      const ready = new Promise((resolve) => { release = resolve; });
      const detach = attachSatellite({
        client: device, events: VoiceAssistantEvent, followUp: true,
        async runTurn({ onTranscript }) {
          onTranscript("capture");
          return { kind: "audio", replyText: "reply" };
        },
        externalAudio: {
          async play(_result, signal) {
            externalCalls++;
            await ready;
            assert.equal(signal.aborted, false);
            return { state: mode, success: mode === "completed" };
          },
        },
        encode() { encoded++; return Buffer.alloc(1); },
        playback: { publish() { published++; return { url: "http://synthetic.test/a.wav", revoke() {} }; } },
        report(event, details) { if (event === "turn.ended") finish(details.outcome); },
      });
      try {
        device.start();
        device.capture();
        await setImmediate();
        device.start();
        assert.equal(externalCalls, 1);
        assert.deepEqual(device.frames.slice(-2).map(([event]) => event), ["STT_END", "INTENT_START"]);
        release();
        assert.equal(await ended, mode === "completed" ? "external-completed" : "failed");
        assert.equal(encoded, 0);
        assert.equal(published, 0);
        assert.equal(device.frames.filter(([event]) => event === "RUN_END").length, 1);
        assert.equal(device.frames.filter(([event]) => event === "TTS_END").length, published);
        assert.equal(device.frames.find(([event]) => event === "INTENT_END")[1].continue_conversation,
          "0");
      } finally { await detach(); }
    });
  }
});

test("native shutdown aborts and drains external cleanup without late local fallback", async () => {
  const device = new Device();
  const stop = new AbortController();
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  let release;
  let completed = false;
  let aborted = false;
  const job = runNativeDevice({
    device: { host: "127.0.0.1" }, psk: Buffer.alloc(32).toString("base64"),
    signal: stop.signal, makeClient: () => device, report() {},
    async runTurn() { return { kind: "audio" }; },
    encode() { assert.fail("must not play fallback after shutdown"); },
    externalAudio: {
      async play(_speech, signal) {
        await new Promise((resolve) => {
          release = resolve;
          signal.addEventListener("abort", () => { aborted = true; }, { once: true });
          ready();
        });
        return { state: "outcome_unknown" };
      },
    },
  }).then(() => { completed = true; });
  await setImmediate();
  device.start();
  device.capture();
  await started;
  stop.abort();
  await setImmediate();
  assert.equal(aborted, true);
  assert.equal(completed, false);
  release();
  await job;
  assert.equal(device.frames.some(([event]) => event === "TTS_END"), false);
});
