import assert from "node:assert/strict";
import { test } from "node:test";
import { maxPcmBytes, pcmToWav } from "../src/pcm.mjs";

test("encodes mono 16-kHz PCM16 with unchanged samples", () => {
  const pcm = Buffer.from([0, 128, 255, 127]);
  const wav = pcmToWav(pcm);
  assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 4);
  assert.deepEqual(wav.subarray(44), pcm);
});
test("rejects empty, misaligned and overlong captures", () => {
  for (const b of [Buffer.alloc(0), Buffer.alloc(1), Buffer.alloc(maxPcmBytes + 2)]) {
    assert.throws(() => pcmToWav(b), RangeError);
  }
  assert.equal(pcmToWav(Buffer.alloc(maxPcmBytes)).length, maxPcmBytes + 44);
});
