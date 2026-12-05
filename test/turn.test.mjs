import assert from "node:assert/strict";
import { test } from "node:test";
import { runVoiceTurn } from "../src/turn.mjs";

test("converts audio, routes text to the device session, and returns speech", async () => {
  const steps = [];
  const pcm = Buffer.from([1, 2]);
  const audio = Buffer.from([3, 4]);
  const result = await runVoiceTurn({
    pcm, sessionKey: "test-device",
    transcribe: async wav => { steps.push("stt"); assert.deepEqual(wav.subarray(44), pcm); return " question "; },
    reply: async (text, opts) => { steps.push("agent"); assert.equal(text, "question"); assert.equal(opts.sessionKey, "test-device"); return " answer "; },
    synthesize: async text => { steps.push("tts"); assert.equal(text, "answer"); return audio; },
  });
  assert.deepEqual(steps, ["stt", "agent", "tts"]);
  assert.deepEqual(result, { kind: "audio", audio });
});

test("does not invoke the next stage after cancellation", async () => {
  const controller = new AbortController();
  await assert.rejects(runVoiceTurn({
    pcm: Buffer.alloc(2), sessionKey: "test-device", signal: controller.signal,
    transcribe: async () => { controller.abort(); return "question"; },
    reply: () => assert.fail("agent invoked after cancellation"),
  }), { name: "AbortError" });
});

test("silence neither invokes the agent nor produces audio", async () => {
  assert.deepEqual(await runVoiceTurn({
    pcm: Buffer.alloc(2), sessionKey: "test-device", transcribe: async () => " ",
    reply: () => assert.fail("agent invoked for silence"),
  }), { kind: "empty-input" });
});
