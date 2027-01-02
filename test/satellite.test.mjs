import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { VoiceAssistantEvent } from "esphome-client";
import { attachSatellite } from "../src/satellite.mjs";
import { runNativeDevice } from "../src/native.mjs";
import { runOpenClawVoiceTurn } from "../src/openclaw-turn.mjs";
import { satelliteOutput } from "../src/output-contract.mjs";
import { startPlaybackServer } from "../src/playback.mjs";
import { pcmToWav } from "../src/pcm.mjs";
import { timestampGapM4a } from "../test-support/audio-fixtures.mjs";

class Device extends EventEmitter {
  isEncrypted = true;
  frames = [];
  voiceAssistant = {
    respondToRequest: (options) => this.frames.push([options?.error ? "REFUSED" : "ACK"]),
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
    playback,
    report(name, { outcome }) { if (name === "turn.ended" || name === "device.connected") resolveEvent([name, outcome]); },
    runTurn({ pcm, signal, onTranscript }) {
      return runOpenClawVoiceTurn({
        api: { config: {}, runtime }, accountId, route, ctxPayload: { SessionKey: route.sessionKey },
        pcm, signal, onTranscript, readAgentRunTerminalOutcome: () => undefined,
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
    "ACK", "RUN_START", "STT_START", "STT_VAD_START", "STT_VAD_END", "STT_END", "INTENT_START",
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
    output: satelliteOutput(() => assert.fail("should not encode stale speech")),
  });
  device.start();
  device.capture();
  let drained = false;
  const drain = detach().then(() => { drained = true; });
  assert.equal(signal.aborted, true);
  await setImmediate();
  const premature = drained;
  resolve({ kind: "audio" });
  await drain;
  assert.equal(premature, false, "detach must join the pending runTurn");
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
    if (!accepted) client.emit("voiceAssistantAudio", { data: Buffer.alloc(0), end: true });
    await setImmediate();
    assert.equal(calls, Number(accepted), "end-of-stream cannot admit insufficient speech");
    await detach();
  }
});

test("SDK end closes short input immediately and dispatches the next utterance without silence", async (t) => {
  const client = new Device();
  const outcomes = [];
  const captures = [];
  const detach = attachSatellite({
    client, events: VoiceAssistantEvent,
    report(event, details) { if (event === "turn.ended") outcomes.push(details.outcome); },
    async runTurn({ pcm }) { captures.push(pcm); return { kind: "empty-reply" }; },
  });
  t.after(detach);
  const count = (event) => client.frames.filter(([name]) => name === event).length;
  const voice = Buffer.alloc(3200, 0x10); // 100 ms of voiced PCM16
  client.start();
  client.emit("voiceAssistantAudio", { data: voice.subarray(0, 640) });
  client.emit("voiceAssistantAudio", { data: Buffer.alloc(0), end: true });
  assert.deepEqual(outcomes, ["empty-input"]);
  assert.equal(count("RUN_END"), 1);
  assert.equal(captures.length, 0);

  client.start();
  assert.equal(count("RUN_START"), 2);
  client.emit("voiceAssistantAudio", { data: voice, end: true });
  client.emit("voiceAssistantAudio", { data: Buffer.alloc(0), end: true });
  await setImmediate();
  assert.deepEqual(captures, [voice]);
  assert.deepEqual(outcomes, ["empty-input", "empty-reply"]);
  assert.equal(count("RUN_END"), 2);
});

test("external output ends Assist once without a local clip or fallback", async (t) => {
  for (const id of ["http", "musiccast"]) for (const mode of ["completed", "failed", "outcome_unknown"]) {
    await t.test(id + " " + mode, async () => {
      const events = [];
      const device = new Device();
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
        output: { id,
          async play(_result, signal) {
            externalCalls++;
            await ready;
            assert.equal(signal.aborted, false);
            return { state: mode, success: mode === "completed" };
          },
        },
        playback: { publish() { published++; return { url: "http://synthetic.test/a.wav", revoke() {} }; } },
        report(event, details) {
          if (event.startsWith("output.")) events.push([event, details.outcome]);
          if (event === "turn.ended") finish(details.outcome);
        },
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
        assert.deepEqual(events, [["output." + id, mode]]);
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
    output: { id: "http",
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

// Deliberately non-cooperative providers make ownership (not just notification
// of abort) observable. Late success and late rejection must both be joined.
function pendingStage(stage) {
  const entered = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const calls = [];
  let signal;
  let filePath;
  const pause = async (name, value) => {
    calls.push(name);
    if (name === stage) {
      entered.resolve();
      await pending.promise;
    }
    return value;
  };
  const params = {
    api: { config: {}, runtime: {
      mediaUnderstanding: { async transcribeAudioFile(input, execution) {
        filePath = input.filePath;
        assert.equal(execution.signal, signal);
        return pause("stt", { text: "fixture transcript" });
      } },
      channel: { inbound: { async dispatch(input) {
        assert.equal(input.replyOptions.abortSignal, signal);
        await pause("agent");
        await input.delivery.deliver({ text: "fixture reply" }, { kind: "final" });
        return { dispatched: true, admission: { kind: "dispatch" } };
      } } },
    } },
    readAgentRunTerminalOutcome: () => undefined,
    accountId: "test",
    route: { agentId: "test", channel: "clawsat", accountId: "test", sessionKey: "agent:test:clawsat:test:direct:fixture" },
    ctxPayload: { SessionKey: "agent:test:clawsat:test:direct:fixture" },
    synthesizeSpeech(input) {
      // Buffered SDK synthesis has no caller AbortSignal parameter.
      assert.deepEqual(Object.keys(input).sort(), ["accountId", "agentId", "cfg", "channel", "text"]);
      return pause("tts", { success: true, audioBuffer: Buffer.from("audio"), outputFormat: "wav", fileExtension: ".wav" });
    },
  };
  return {
    entered: entered.promise, release: pending.resolve, reject: pending.reject, calls,
    get signal() { return signal; },
    get filePath() { return filePath; },
    runTurn(input) { signal = input.signal; return runOpenClawVoiceTurn({ ...params, ...input }); },
    output: stage === "http" ? {
      id: "http",
      play(_speech, receivedSignal) {
        assert.equal(receivedSignal, signal);
        return pause("http", { state: "completed", success: true });
      },
    } : satelliteOutput(input => {
      assert.equal(input.signal, signal);
      return pause("encoding", Buffer.from("encoded"));
    }),
    playback: { publish() { assert.fail("cancelled turn must never publish"); } },
  };
}

for (const stage of ["stt", "agent", "tts", "encoding", "http"]) {
  for (const ending of ["detach", "timeout", "cancel", "shutdown"]) {
    // HTTP output takes over with its own bounded budget, not responseMs.
    if (stage === "http" && ending === "timeout") continue;
    for (const outcome of ["resolve", "reject"]) {
      test(`${ending} joins pending ${stage} on late ${outcome}`, { timeout: 5000 }, async (t) => {
        if (ending === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
        const fx = pendingStage(stage);
        const client = new Device();
        const ended = Promise.withResolvers();
        const connected = Promise.withResolvers();
        const stop = new AbortController();
        const report = (event) => {
          if (event === "turn.ended") ended.resolve();
          if (event === "device.connected") connected.resolve();
        };
        let job;
        let detach;
        if (ending === "shutdown") {
          job = runNativeDevice({ ...fx, device: { host: "127.0.0.1" },
            psk: Buffer.alloc(32).toString("base64"), signal: stop.signal,
            makeClient: () => client, report });
          await connected.promise;
        } else {
          detach = attachSatellite({ ...fx, client, events: VoiceAssistantEvent,
            responseMs: 90_000, report });
        }
        client.start();
        client.capture();
        await fx.entered;
        if (ending === "timeout") t.mock.timers.tick(90_000);
        else if (ending === "shutdown") stop.abort();
        else if (ending === "detach") detach();
        else if (ending === "cancel") client.emit("voiceAssistantRequest", { start: false });
        await ended.promise;
        assert.equal(fx.signal.aborted, true);
        let drained = false;
        const drain = (job ?? detach()).then(() => { drained = true; });
        if (detach) assert.equal(detach(), detach(), "detach is idempotent while draining");
        await setImmediate();
        const premature = drained;
        if (outcome === "reject") fx.reject(new Error("late fixture failure"));
        else fx.release();
        await drain;
        assert.equal(premature, false, "owned work must really settle before drain completes");
        assert.equal(client.frames.some(([event]) => ["TTS_END", "INTENT_END"].includes(event)), false);
        assert.equal(fx.calls.at(-1), stage, "no later pipeline stage after abort");
        const { stat } = await import("node:fs/promises");
        await assert.rejects(stat(fx.filePath), { code: "ENOENT" });
      });
    }
  }
}

for (const ending of ["cancel", "timeout"]) for (const outcome of ["resolve", "reject"]) {
  test(`${ending} retains admission until old work really settles on ${outcome}`, { timeout: 5000 }, async (t) => {
    if (ending === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    const client = new Device(), pending = Promise.withResolvers();
    let calls = 0, oldSignal;
    const detach = attachSatellite({ client, events: VoiceAssistantEvent,
      runTurn({ signal }) {
        calls++;
        if (calls === 1) { oldSignal = signal; return pending.promise; }
        return Promise.resolve({ kind: "empty-input" });
      },
      playback: { publish() { assert.fail("cancelled audio must not publish"); } },
      output: satelliteOutput(() => assert.fail("cancelled audio must not encode")),
    });
    t.after(async () => { const drain = detach(); pending.resolve({ kind: "audio" }); await drain; });
    client.start(); client.capture();
    if (ending === "cancel") client.emit("voiceAssistantRequest", { start: false });
    else t.mock.timers.tick(90_000);
    assert.equal(oldSignal.aborted, true);
    for (let n = 0; n < 5; n++) {
      client.start(); client.capture();
      client.emit("voiceAssistantRequest", { start: false });
      await setImmediate();
      assert.equal(calls, 1, "unsettled cancelled work still owns admission");
    }
    assert.equal(client.frames.filter(([name]) => name === "REFUSED").length, 5);
    assert.equal(client.frames.filter(([name]) => name === "ACK").length, 1);
    if (outcome === "reject") pending.reject(new Error("synthetic late failure"));
    else pending.resolve({ kind: "audio" });
    await setImmediate();
    assert.equal(calls, 1, "busy starts were not queued or replayed");
    client.start(); client.capture(); await setImmediate();
    assert.equal(calls, 2, "fresh starts resume after real settlement");
    assert.equal(client.frames.some(([name]) => name === "TTS_END"), false);
  });
}

test("held buffered TTS keeps its slot while a sibling satellite can proceed", { timeout: 5000 }, async (t) => {
  const fx = pendingStage("tts"), first = new Device(), sibling = new Device();
  let firstCalls = 0, siblingCalls = 0;
  const detach = attachSatellite({ ...fx, client: first, events: VoiceAssistantEvent,
    runTurn(input) { firstCalls++; return fx.runTurn(input); },
  });
  const detachSibling = attachSatellite({ client: sibling, events: VoiceAssistantEvent,
    async runTurn() { siblingCalls++; return { kind: "empty-input" }; },
  });
  t.after(async () => { const drain = detach(); fx.release(); await Promise.all([drain, detachSibling()]); });
  first.start(); first.capture(); await fx.entered;
  first.emit("voiceAssistantRequest", { start: false });
  for (let n = 0; n < 5; n++) { first.start(); first.capture(); }
  assert.equal(firstCalls, 1);
  assert.equal(fx.calls.filter(name => name === "tts").length, 1);
  sibling.start(); sibling.capture(); await setImmediate();
  assert.equal(siblingCalls, 1);
  assert.equal(firstCalls, 1);
  assert.equal(first.frames.some(([name]) => name === "TTS_END"), false);
});

test("a failed busy response cannot release outstanding work", async (t) => {
  const client = new Device(), pending = Promise.withResolvers();
  let calls = 0, refusals = 0;
  const detach = attachSatellite({ client, events: VoiceAssistantEvent,
    runTurn() { calls++; return pending.promise; },
    playback: { publish() { assert.fail("cancelled output"); } },
  });
  t.after(async () => { const drain = detach(); pending.resolve({ kind: "empty-input" }); await drain; });
  client.start(); client.capture();
  client.emit("voiceAssistantRequest", { start: false });
  const respond = client.voiceAssistant.respondToRequest;
  client.voiceAssistant.respondToRequest = ({ error } = {}) => {
    assert.equal(error, true);
    refusals++;
    throw new Error("synthetic response failure");
  };
  assert.doesNotThrow(() => client.start());
  assert.doesNotThrow(() => client.start());
  assert.equal(calls, 1);
  assert.equal(refusals, 2, "the busy path actually tried both refusals");
  pending.resolve({ kind: "empty-input" }); await setImmediate();
  client.voiceAssistant.respondToRequest = respond;
  client.start(); client.capture(); await setImmediate();
  assert.equal(calls, 2, "send errors do not permanently occupy the slot");
});

test("reentrant detach in runTurn still owns that processing task", async () => {
  const client = new Device();
  const pending = Promise.withResolvers();
  let drain;
  let drained = false;
  const detach = attachSatellite({ client, events: VoiceAssistantEvent,
    runTurn() { drain = detach().then(() => { drained = true; }); return pending.promise; },
    output: satelliteOutput(() => assert.fail("stale encoding")),
  });
  client.start(); client.capture();
  await setImmediate();
  const premature = drained;
  pending.resolve({ kind: "audio" });
  await drain;
  assert.equal(premature, false);
});

test("native disconnect cannot reconnect before old provider settlement", async () => {
  const { setTimeout: delay } = await import("node:timers/promises");
  const stop = new AbortController();
  const pending = Promise.withResolvers();
  const connected = Promise.withResolvers();
  const reconnected = Promise.withResolvers();
  const first = new Device();
  let connections = 0;
  let turnSignal;
  const job = runNativeDevice({ device: { host: "127.0.0.1" },
    psk: Buffer.alloc(32).toString("base64"), signal: stop.signal,
    makeClient() { return ++connections === 1 ? first : new Device(); },
    report(event) {
      if (event === "device.connected") (connections === 1 ? connected : reconnected).resolve();
    },
    runTurn({ signal }) { turnSignal = signal; return pending.promise; },
    output: satelliteOutput(() => assert.fail("stale encoding")),
  });
  await connected.promise;
  first.start(); first.capture(); first.disconnect();
  assert.equal(turnSignal.aborted, true);
  await delay(1100); // Longer than the unchanged one-second reconnect delay.
  const premature = connections;
  pending.reject(new Error("disconnected provider settled"));
  await reconnected.promise;
  stop.abort();
  await job;
  assert.equal(premature, 1);
  assert.equal(connections, 2);
});

test("cooperative provider cancellation drains shutdown without a grace-period timer", async () => {
  const client = new Device();
  const stop = new AbortController();
  const connected = Promise.withResolvers();
  let aborted = false;
  const job = runNativeDevice({ device: { host: "127.0.0.1" },
    psk: Buffer.alloc(32).toString("base64"), signal: stop.signal,
    makeClient: () => client,
    report(event) { if (event === "device.connected") connected.resolve(); },
    runTurn({ signal }) {
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => {
        aborted = true;
        reject(signal.reason);
      }, { once: true }));
    },
  });
  await connected.promise;
  client.start(); client.capture(); stop.abort();
  await job;
  assert.equal(aborted, true);
});

test("abort listener reentering detach receives the same pending drain", async () => {
  const client = new Device();
  const pending = Promise.withResolvers();
  let reentrantDrain;
  const detach = attachSatellite({ client, events: VoiceAssistantEvent,
    runTurn({ signal }) {
      signal.addEventListener("abort", () => { reentrantDrain = detach(); }, { once: true });
      return pending.promise;
    },
    output: satelliteOutput(() => assert.fail("stale encoding")),
  });
  client.start(); client.capture();
  const drain = detach();
  let drained = false;
  Promise.resolve(reentrantDrain).then(() => { drained = true; });
  await setImmediate();
  const premature = drained;
  pending.resolve({ kind: "audio" });
  await drain;
  assert.equal(reentrantDrain, drain, "abort callback must see the shared drain");
  assert.equal(premature, false, "reentrant detach must join pending work");
  assert.equal(client.frames.some(([event]) => event === "TTS_END"), false);
});

test("throwing turn.ended diagnostics cannot bypass native disconnect/shutdown drain", async () => {
  const client = new Device();
  const pending = Promise.withResolvers();
  const connected = Promise.withResolvers();
  const stop = new AbortController();
  let completed = false;
  let signal;
  let ended = 0;
  const job = runNativeDevice({ device: { host: "127.0.0.1" },
    psk: Buffer.alloc(32).toString("base64"), signal: stop.signal,
    makeClient: () => client,
    runTurn(input) { signal = input.signal; return pending.promise; },
    output: satelliteOutput(() => assert.fail("stale encoding")),
    report(event) {
      if (event === "device.connected") connected.resolve();
      if (event === "turn.ended") { ended++; throw new Error("diagnostic fixture failure"); }
    },
  }).then(() => { completed = true; });
  await connected.promise;
  client.start(); client.capture();
  let disconnectError;
  try { client.disconnect(); } catch (error) { disconnectError = error; }
  stop.abort();
  await setImmediate();
  const premature = completed;
  pending.reject(new Error("late provider failure"));
  await job;
  assert.equal(premature, false, "native shutdown must join the disconnected provider");
  assert.equal(disconnectError, undefined, "diagnostic failure must not escape disconnect");
  assert.equal(ended, 1);
  assert.equal(signal.aborted, true);
  assert.equal(client.frames.some(([event]) => event === "TTS_END"), false);
});

for (const timestampGap of [false, true]) {
  test(`over-limit local speech fails without publication (${timestampGap ? "M4A timestamp gap" : "PCM WAV"})`, async (t) => {
    const device = new Device();
    let finish;
    const ended = new Promise((resolve) => { finish = resolve; });
    let published = 0;
    // Valid 16 kHz PCM fixture; actual FFmpeg runs in encodeAnnouncement.
    const pcmBytes = 91 * 32_000;
    const head = pcmToWav(Buffer.alloc(2)).subarray(0, 44);
    head.writeUInt32LE(pcmBytes + 36, 4);
    head.writeUInt32LE(pcmBytes, 40);
    const detach = attachSatellite({
      client: device, events: VoiceAssistantEvent, followUp: true,
      async runTurn() {
        return { kind: "audio", audio: timestampGap ? timestampGapM4a() : Buffer.concat([head, Buffer.alloc(pcmBytes)]),
          fileExtension: timestampGap ? ".m4a" : ".wav", replyText: "oversized reply" };
      },
      playback: { publish() { published++; return { url: "http://synthetic.test/a.wav", revoke() {} }; } },
      report(event, details) { if (event === "turn.ended") finish(details.outcome); },
    });
    t.after(() => detach());
    device.start();
    device.capture();
    assert.equal(await ended, "failed");
    assert.equal(published, 0);
    assert.equal(device.frames.some(([event]) => event === "TTS_END" || event === "TTS_START"), false);
    assert.deepEqual(device.frames.slice(-2).map(([event]) => event), ["ERROR", "RUN_END"]);
  });
}

function conversationFixture(t, conversation, options = {}) {
  const device = new Device();
  const outcomes = [];
  const calls = [];
  const detach = attachSatellite({
    client: device, events: VoiceAssistantEvent, conversation,
    playback: { publish() { return { url: 'http://example.invalid/fixture.wav', revoke() {} }; } },
    output: { id: 'voice_pe', satellite: true, async play() { return { audio: Buffer.from('wav') }; } },
    async runTurn(params) { calls.push(params); return { kind: 'audio', replyText: 'reply' }; },
    report(event, details) { if (event === 'turn.ended') outcomes.push(details.outcome); },
    ...options,
  });
  t.after(detach);
  return { device, outcomes, calls, detach,
    async speak(id) {
      device.start(id); device.capture(); await setImmediate();
      return device.frames.filter(([name]) => name === 'INTENT_END').at(-1)?.[1];
    },
  };
}

for (const enabled of [false, true]) {
  test(`native speech phases wait for qualified speech and occur once: conversation=${enabled}`, async t => {
    const fx = conversationFixture(t, { enabled });
    fx.device.start();
    const phases = () => fx.device.frames.map(([name]) => name);
    assert.deepEqual(phases(), ['ACK', 'RUN_START', 'STT_START']);
    fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(3200) });
    const speech = Buffer.alloc(1600);
    for (let n = 0; n < speech.length; n += 2) speech.writeInt16LE(3000, n);
    fx.device.emit('voiceAssistantAudio', { data: speech });
    assert.equal(phases().includes('STT_VAD_START'), false, '50ms is not yet qualified speech');
    fx.device.emit('voiceAssistantAudio', { data: speech });
    assert.deepEqual(phases(), ['ACK', 'RUN_START', 'STT_START', 'STT_VAD_START']);
    fx.device.emit('voiceAssistantAudio', { data: speech });
    fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(22400) });
    await setImmediate();
    assert.equal(phases().filter(name => name === 'STT_VAD_START').length, 1);
    assert.equal(phases().filter(name => name === 'STT_VAD_END').length, 1);
    assert.ok(phases().indexOf('STT_START') < phases().indexOf('STT_VAD_START'));
    assert.ok(phases().indexOf('STT_VAD_START') < phases().indexOf('STT_VAD_END'));
  });
}

test('silent follow-up and cancellation never announce detected speech', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 1000 });
  const first = await fx.speak();
  fx.device.frames.length = 0;
  fx.device.start(first.conversation_id);
  const click = Buffer.alloc(1024);
  for (let n = 0; n < click.length; n += 2) click.writeInt16LE(3000, n);
  fx.device.emit('voiceAssistantAudio', { data: click });
  fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(32000) });
  assert.equal(fx.outcomes.at(-1), 'empty-input');
  assert.equal(fx.device.frames.some(([name]) => name === 'STT_VAD_START' || name === 'STT_VAD_END'), false);
  fx.device.start();
  fx.device.emit('voiceAssistantRequest', { start: false });
  assert.equal(fx.outcomes.at(-1), 'cancelled');
  assert.equal(fx.device.frames.some(([name]) => name === 'STT_VAD_START' || name === 'STT_VAD_END'), false);
});

test('failure sending detected-speech event ends the turn without provider work', async t => {
  const fx = conversationFixture(t, { enabled: true });
  const send = fx.device.voiceAssistant.sendEvent;
  fx.device.voiceAssistant.sendEvent = (number, fields) => {
    if (number === VoiceAssistantEvent.STT_VAD_START) throw new Error('fixture send failure');
    send(number, fields);
  };
  fx.device.start();
  fx.device.capture();
  await setImmediate();
  assert.equal(fx.outcomes.at(-1), 'failed');
  assert.equal(fx.calls.length, 0);
  assert.equal(fx.device.frames.some(([name]) => name === 'TTS_END'), false);
});

test('a follow-up announces its own detected speech only after new audio', async t => {
  const fx = conversationFixture(t, { enabled: true });
  const first = await fx.speak();
  fx.device.frames.length = 0;
  fx.device.start(first.conversation_id);
  assert.deepEqual(fx.device.frames.map(([name]) => name), ['ACK', 'RUN_START', 'STT_START']);
  fx.device.capture();
  await setImmediate();
  assert.equal(fx.device.frames.filter(([name]) => name === 'STT_VAD_START').length, 1);
  assert.equal(fx.outcomes.at(-1), 'sent');
});

for (const maxFollowUps of [0, 1, 3, 'unlimited']) {
  test(`conversation permits exactly configured additional rounds: ${maxFollowUps}`, async t => {
    const fx = conversationFixture(t, { enabled: true, maxFollowUps });
    let id;
    const rounds = maxFollowUps === 'unlimited' ? 8 : maxFollowUps + 1;
    for (let n = 0; n < rounds; n++) {
      const intent = await fx.speak(id);
      assert.equal(intent.continue_conversation, maxFollowUps === 'unlimited' || n < maxFollowUps ? '1' : '0');
      id = intent.conversation_id;
    }
    assert.equal(fx.calls.length, rounds);
    assert.ok(fx.outcomes.every(outcome => outcome === 'sent'));
  });
}

test('Decision closure returns to wake-word standby without TTS or another recording', async t => {
  const events = [];
  const fx = conversationFixture(t, { enabled: true, useDecisionModel: true }, {
    async runTurn({ onTranscript, onDecision }) {
      onTranscript('Danke.');
      onDecision({ outcome: 'close' });
      return { kind: 'conversation-ended' };
    },
    report(event, details) { events.push({ event, details }); },
  });
  const intent = await fx.speak();
  assert.equal(intent.continue_conversation, '0');
  assert.equal(fx.device.frames.some(([event]) => ['TTS_START', 'TTS_END', 'ERROR'].includes(event)), false);
  assert.equal(fx.device.frames.at(-1)[0], 'RUN_END');
  assert.deepEqual(events.filter(x => x.event === 'conversation.decision').map(x => x.details.outcome), ['close']);
  assert.equal(events.at(-1).details.outcome, 'conversation-ended');
});

test('Decision diagnostics stay absent when the optional integration is disabled', async t => {
  const fx = conversationFixture(t, { enabled: true }, {
    async runTurn(params) {
      assert.equal(params.onDecision, undefined);
      return { kind: 'audio', replyText: 'reply' };
    },
  });
  assert.equal((await fx.speak()).continue_conversation, '1');
});

test('agent conversation end finishes the current spoken reply without rearming', async t => {
  const fx = conversationFixture(t, { enabled: true, maxFollowUps: 'unlimited' }, {
    async runTurn() { return { kind: 'audio', replyText: 'Goodbye', endConversation: true }; },
  });
  assert.equal((await fx.speak()).continue_conversation, '0');
  assert.equal(fx.device.frames.filter(([name]) => name === 'TTS_END').length, 1);
});

test('follow-up waits for the firmware request; silence ends it without STT or another response', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 1000 });
  const intent = await fx.speak();
  assert.equal(fx.calls.length, 1, 'no proactive recording while audio plays');
  fx.device.start(intent.conversation_id);
  fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(32000) });
  assert.equal(fx.calls.length, 1);
  assert.equal(fx.outcomes.at(-1), 'empty-input');
  assert.equal(fx.device.frames.filter(([name]) => name === 'TTS_END').length, 1);
  assert.equal((await fx.speak(intent.conversation_id)).continue_conversation, '1', 'ended chain cannot spend old budget');
});

test('quiet timeout uses the configured duration instead of the legacy five-second shortcut', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 8000 });
  const intent = await fx.speak();
  fx.device.start(intent.conversation_id);
  for (let n = 0; n < 5; n++) fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(32000) });
  assert.equal(fx.outcomes.length, 1);
  for (let n = 0; n < 3; n++) fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(32000) });
  assert.equal(fx.outcomes.at(-1), 'empty-input');
  assert.equal(fx.calls.length, 1);
});

test('a new wake or an unmatched conversation ID resets the finite budget', async t => {
  const fx = conversationFixture(t, { enabled: true, maxFollowUps: 1 });
  const first = await fx.speak();
  assert.equal((await fx.speak(first.conversation_id)).continue_conversation, '0');
  assert.equal((await fx.speak('unmatched')).continue_conversation, '1');
  assert.equal((await fx.speak()).continue_conversation, '1');
});

test('disabling conversation mode retains legacy single follow-up behavior', async t => {
  const fx = conversationFixture(t, { enabled: false, maxFollowUps: 'unlimited' }, { followUp: true });
  const first = await fx.speak();
  assert.equal(first.continue_conversation, '1');
  assert.equal((await fx.speak(first.conversation_id)).continue_conversation, '0');
});

test('a cancelled capture drops the chain and does not reopen itself', async t => {
  const fx = conversationFixture(t, { enabled: true, maxFollowUps: 1 });
  const first = await fx.speak();
  fx.device.start(first.conversation_id);
  fx.device.emit('voiceAssistantRequest', { start: false });
  assert.equal(fx.outcomes.at(-1), 'cancelled');
  assert.equal(fx.calls.length, 1);
  assert.equal((await fx.speak(first.conversation_id)).continue_conversation, '1');
});

test('follow-up silence expires by wall clock even when no audio frames arrive', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 1000 });
  const intent = await fx.speak();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fx.device.start(intent.conversation_id);
  t.mock.timers.tick(1000);
  assert.equal(fx.outcomes.at(-1), 'empty-input');
  assert.equal(fx.calls.length, 1);
  assert.equal(fx.device.frames.filter(([name]) => name === 'INTENT_END').at(-1)[1].continue_conversation, '0');
});

test('speech replaces follow-up idle deadline with the normal recording budget', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 1000 });
  const intent = await fx.speak();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fx.device.start(intent.conversation_id);
  t.mock.timers.tick(900);
  const speech = Buffer.alloc(3200);
  for (let n = 0; n < speech.length; n += 2) speech.writeInt16LE(3000, n);
  fx.device.emit('voiceAssistantAudio', { data: speech });
  t.mock.timers.tick(200);
  assert.equal(fx.calls.length, 1, 'speech did not get cut off by the idle deadline');
  fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(22400) });
  await setImmediate();
  assert.equal(fx.calls.length, 2);
});

for (const kind of ['empty-input', 'empty-reply', 'failure']) {
  test(`conversation ${kind} explicitly clears firmware continuation`, async t => {
    let next = false;
    const fx = conversationFixture(t, { enabled: true, maxFollowUps: 'unlimited' }, {
      async runTurn() {
        if (next) {
          if (kind === 'failure') throw new Error('fixture');
          return { kind };
        }
        next = true;
        return { kind: 'audio', replyText: 'reply' };
      },
    });
    const intent = await fx.speak();
    assert.equal(intent.continue_conversation, '1');
    assert.equal((await fx.speak(intent.conversation_id)).continue_conversation, '0');
    assert.equal(fx.device.frames.filter(([name]) => name === 'TTS_END').length, 1);
  });
}

// Feed 16 kHz PCM at its actual sample duration on a virtual wall clock.
// This models both stream duration and timer deadlines without sleeping.
function pacedAudio(t, device, ms, level = 0) {
  for (let remaining = ms; remaining > 0;) {
    const duration = Math.min(32, remaining);
    const data = Buffer.alloc(duration * 32);
    for (let n = 0; level && n < data.length; n += 2) data.writeInt16LE(level, n);
    device.emit('voiceAssistantAudio', { data });
    t.mock.timers.tick(duration);
    remaining -= duration;
  }
}

for (const [idleTimeoutMs, captureMs, waitMs, speechMs] of [
  [30000, 12000, 28000, 3000], [8000, 30000, 7000, 24000],
]) {
  test(`paced follow-up excludes waiting silence from PCM cap: ${idleTimeoutMs}/${captureMs}`, async t => {
    const fx = conversationFixture(t, { enabled: true, idleTimeoutMs }, { captureMs });
    const first = await fx.speak();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    fx.device.start(first.conversation_id);
    pacedAudio(t, fx.device, waitMs);
    pacedAudio(t, fx.device, speechMs, 3000);
    pacedAudio(t, fx.device, 736);
    await setImmediate();
    assert.equal(fx.calls.length, 2, 'one valid follow-up reaches STT');
    assert.equal(fx.outcomes.at(-1), 'sent');
    assert.equal(fx.device.frames.some(([event]) => event === 'ERROR'), false);
    assert.ok(fx.calls[1].pcm.length <= 30 * 32000);
    assert.ok(fx.calls[1].pcm.length < (speechMs + 1100) * 32, 'only a short pre-roll retained');
  });
}

for (const idleTimeoutMs of [8000, 20000]) {
  test(`paced follow-up click preserves quiet deadline: ${idleTimeoutMs}`, async t => {
    const fx = conversationFixture(t, { enabled: true, idleTimeoutMs });
    const first = await fx.speak();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    fx.device.start(first.conversation_id);
    pacedAudio(t, fx.device, 500);
    pacedAudio(t, fx.device, 32, 3000);
    pacedAudio(t, fx.device, idleTimeoutMs - 533);
    assert.equal(fx.outcomes.length, 1, 'noise must neither shorten nor extend idle time');
    t.mock.timers.tick(1);
    assert.equal(fx.outcomes.at(-1), 'empty-input');
    assert.equal(fx.calls.length, 1);
  });
}

test('paced follow-up accepts late speech after an earlier click', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 20000 });
  const first = await fx.speak();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fx.device.start(first.conversation_id);
  pacedAudio(t, fx.device, 500);
  pacedAudio(t, fx.device, 32, 3000);
  pacedAudio(t, fx.device, 14468);
  pacedAudio(t, fx.device, 3000, 3000);
  pacedAudio(t, fx.device, 736);
  await setImmediate();
  assert.equal(fx.calls.length, 2);
  assert.equal(fx.outcomes.at(-1), 'sent');
});

test('paced follow-up speech beginning just before idle deadline can qualify', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 1000 });
  const first = await fx.speak();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fx.device.start(first.conversation_id);
  pacedAudio(t, fx.device, 968);
  pacedAudio(t, fx.device, 1024, 3000);
  pacedAudio(t, fx.device, 736);
  await setImmediate();
  assert.equal(fx.calls.length, 2);
  assert.equal(fx.outcomes.at(-1), 'sent');
});

test('paced follow-up at maximum capture duration stops at PCM cap without ERROR', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 8000 }, { captureMs: 30000 });
  const first = await fx.speak();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fx.device.start(first.conversation_id);
  pacedAudio(t, fx.device, 7000);
  pacedAudio(t, fx.device, 30000, 3000);
  await setImmediate();
  assert.equal(fx.calls.length, 2);
  assert.equal(fx.outcomes.at(-1), 'sent');
  assert.equal(fx.device.frames.some(([event]) => event === 'ERROR'), false);
  assert.equal(fx.calls[1].pcm.length, 30 * 32000);
});

test('follow-up click without further packets does not extend the idle deadline', async t => {
  const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 8000 });
  const first = await fx.speak();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  fx.device.start(first.conversation_id);
  t.mock.timers.tick(500);
  pacedAudio(t, fx.device, 32, 3000);
  // Tick separate deadlines as Node mock timers do not advance inside callbacks.
  t.mock.timers.tick(700);
  t.mock.timers.tick(6767);
  assert.equal(fx.outcomes.length, 1);
  t.mock.timers.tick(1);
  assert.equal(fx.outcomes.at(-1), 'empty-input');
  assert.equal(fx.calls.length, 1);
});

test('legacy follow-up keeps its armed ID after an idle firmware stop', async t => {
  const fx = conversationFixture(t, { enabled: false }, { followUp: true });
  const first = await fx.speak();
  fx.device.emit('voiceAssistantRequest', { start: false });
  assert.equal((await fx.speak(first.conversation_id)).continue_conversation, '0');
});

for (const [minSpeechMs, firstWordMs, pauseMs] of [[100, 64, 320], [500, 320, 416]]) {
  test(`paced follow-up retains first word across candidate pause: ${minSpeechMs}`, async t => {
    const fx = conversationFixture(t, { enabled: true, idleTimeoutMs: 8000 }, { minSpeechMs });
    fx.device.start();
    const initialSpeech = Buffer.alloc(minSpeechMs * 32);
    for (let i = 0; i < initialSpeech.length; i += 2) initialSpeech.writeInt16LE(3000, i);
    fx.device.emit('voiceAssistantAudio', { data: initialSpeech });
    fx.device.emit('voiceAssistantAudio', { data: Buffer.alloc(22400) });
    await setImmediate();
    const first = fx.device.frames.filter(([name]) => name === 'INTENT_END').at(-1)?.[1];
    assert.equal(first?.continue_conversation, '1');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    fx.device.start(first.conversation_id);
    pacedAudio(t, fx.device, 512);
    pacedAudio(t, fx.device, firstWordMs, 1000);
    pacedAudio(t, fx.device, pauseMs);
    pacedAudio(t, fx.device, 256, 3000);
    pacedAudio(t, fx.device, 736);
    await setImmediate();
    assert.equal(fx.calls.length, 2, 'the complete follow-up reaches STT');
    assert.equal(fx.outcomes.at(-1), 'sent');
    const pcm = fx.calls[1].pcm;
    const firstWord = Buffer.alloc(firstWordMs * 32);
    for (let i = 0; i < firstWord.length; i += 2) firstWord.writeInt16LE(1000, i);
    const nextWord = Buffer.alloc(256 * 32);
    for (let i = 0; i < nextWord.length; i += 2) nextWord.writeInt16LE(3000, i);
    const utterance = Buffer.concat([firstWord, Buffer.alloc(pauseMs * 32), nextWord]);
    assert.equal(pcm.subarray(200 * 32, 200 * 32 + utterance.length).equals(utterance), true,
      'all samples of both words and their pause survive after the 200 ms pre-roll');
    let firstWordSamples = 0;
    for (let i = 0; i < pcm.length; i += 2) if (pcm.readInt16LE(i) === 1000) firstWordSamples++;
    assert.equal(firstWordSamples, firstWordMs * 16, 'no first-word sample is lost');
  });
}
