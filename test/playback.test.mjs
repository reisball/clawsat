import assert from "node:assert/strict";
import { test } from "node:test";
import { pcmToWav } from "../src/pcm.mjs";
import { encodeAnnouncement, startPlaybackServer } from "../src/playback.mjs";

test("converts synthetic WAV to stock-compatible PCM16 WAV", async () => {
  const audio = await encodeAnnouncement({ audio: pcmToWav(Buffer.alloc(6400)), fileExtension: ".wav" });
  assert.equal(audio.toString("ascii", 0, 4), "RIFF");
  assert.equal(audio.toString("ascii", 8, 12), "WAVE");
  assert.equal(audio.readUInt32LE(4), audio.length - 8);
  assert.equal(audio.readUInt16LE(20), 1);
  assert.equal(audio.readUInt16LE(22), 1);
  assert.equal(audio.readUInt32LE(24), 48000);
  assert.equal(audio.readUInt16LE(34), 16);
  assert.equal(audio.readUInt32LE(40), audio.length - 44);
});

test("rejects unsupported input and cancellation", async () => {
  await assert.rejects(encodeAnnouncement({ audio: Buffer.from("data"), fileExtension: ".m3u8" }), /Unsupported/);
  const abort = new AbortController();
  const pending = encodeAnnouncement({ audio: pcmToWav(Buffer.alloc(6400)), fileExtension: ".wav", signal: abort.signal });
  abort.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("serves bounded audio only on the correct path, method and peer", async (t) => {
  const server = await startPlaybackServer({ host: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  const clip = pcmToWav(Buffer.alloc(160));
  const target = server.publish(clip, "127.0.0.1");
  const otherPeer = server.publish(clip, "127.0.0.2");
  const full = await fetch(target.url);
  assert.equal(full.headers.get("content-type"), "audio/wav");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), clip);
  assert.equal((await fetch(target.url, { method: "HEAD" })).headers.get("content-length"), String(clip.length));
  assert.equal((await fetch(target.url, { method: "POST" })).status, 404);
  assert.equal((await fetch(otherPeer.url)).status, 404);
  assert.equal((await fetch(target.url + "?extra")).status, 404);
  const range = await fetch(target.url, { headers: { range: "bytes=1-3" } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "IFF");
  assert.match(target.url, /\.wav$/);
  assert.equal((await fetch(target.url, { headers: { range: "bytes=300-" } })).status, 416);
  target.revoke();
  assert.equal((await fetch(target.url)).status, 404);
});

test("expires tokens and rejects wildcard bind and invalid clips", async (t) => {
  await assert.rejects(startPlaybackServer({ host: "::", port: 0 }), /concrete/);
  const server = await startPlaybackServer({ host: "127.0.0.1", port: 0, ttlMs: 10 });
  t.after(() => server.close());
  assert.throws(() => server.publish(Buffer.from("not audio"), "127.0.0.1"), /admit/);
  const target = server.publish(pcmToWav(Buffer.alloc(160)), "127.0.0.1");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal((await fetch(target.url)).status, 404);
});

test("External audio encoder rejects longer than 30 seconds rather than truncating", async () => {
  const { encodeExternalWav } = await import("../src/playback.mjs");
  const exact = pcmToWav(Buffer.alloc(30 * 32_000));
  const extra = Buffer.concat([exact, Buffer.alloc(320)]);
  extra.writeUInt32LE(extra.length - 8, 4);
  extra.writeUInt32LE(extra.length - 44, 40);
  const wav = await encodeExternalWav({ audio: exact, fileExtension: ".wav" });
  assert.deepEqual(wav, exact);
  await assert.rejects(encodeExternalWav({ audio: extra, fileExtension: ".wav" }), /exceeds audio limit/);
});


test("the 90-second Voice PE WAV fits both the encoder and HTTP server", async (t) => {
  const head = pcmToWav(Buffer.alloc(2)).subarray(0, 44);
  const pcmBytes = 90 * 32000;
  head.writeUInt32LE(pcmBytes + 36, 4);
  head.writeUInt32LE(pcmBytes, 40);
  const wav = await encodeAnnouncement({ audio: Buffer.concat([head, Buffer.alloc(pcmBytes)]), fileExtension: ".wav" });
  assert.equal(wav.length, 44 + 90 * 96000);
  const server = await startPlaybackServer({ host: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  const { url } = server.publish(wav, "127.0.0.1");
  const response = await fetch(url, { method: "HEAD" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-length"), String(wav.length));
  assert.throws(() => server.publish(Buffer.concat([wav, Buffer.alloc(2)]), "127.0.0.1"), /admit/);
});
