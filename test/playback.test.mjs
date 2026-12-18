import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { get, ServerResponse } from "node:http";
import { pcmToWav } from "../src/pcm.mjs";
import { timestampGapM4a } from "../test-support/audio-fixtures.mjs";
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
  const extra = Buffer.concat([exact, Buffer.alloc(2)]); // one extra PCM16 sample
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
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), wav);
  assert.throws(() => server.publish(Buffer.concat([wav, Buffer.alloc(2)]), "127.0.0.1"), /admit/);
});

// Windows can buffer the complete WAV before a paused client reads a byte.
// Flush real headers, then hold the body above the writable high-water mark
// until the test releases it. Expiry, socket timeouts and revocation stay real.
function holdDownloads(t) {
  const pending = new Map();
  const end = ServerResponse.prototype.end;
  t.mock.method(ServerResponse.prototype, "end", function (body, ...args) {
    if (!Buffer.isBuffer(body) || body.length < this.writableHighWaterMark) {
      return end.call(this, body, ...args);
    }
    this.flushHeaders();
    this.cork();
    assert.equal(this.write(body), false);
    pending.set(this.socket.remotePort, this);
    return this;
  });
  return (url, headers) => pausedDownload(pending, url, headers);
}

async function pausedDownload(pending, url, headers = {}) {
  return await new Promise((resolve, reject) => {
    const request = get(url, { headers, agent: false }, (response) => {
      response.pause();
      const writer = pending.get(response.socket.localPort);
      assert.ok(writer?.writableNeedDrain, "the admitted response must still be backpressured");
      const closed = new Promise(finish => writer.once("close", finish));
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", () => {});
      const done = new Promise((finish) => response.once("close", () => finish({
        complete: response.complete, body: Buffer.concat(chunks),
      })));
      function resume() {
        response.resume();
        if (writer.destroyed) return;
        writer.uncork();
        writer.end();
      }
      resolve({ response, done, closed, resume });
    });
    request.on("error", reject);
  });
}

function largeClip() {
  const wav = Buffer.alloc(44 + 90 * 96000, 0x61);
  wav.write("RIFF");
  return wav;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("admitted slow full and range GETs survive expiry; new GET/HEAD are refused", async (t) => {
  for (const partial of [false, true]) {
    await t.test(partial ? "range" : "full", async (t) => {
      const server = await startPlaybackServer({ host: "127.0.0.1", port: 0, ttlMs: 200 });
      t.after(() => server.close());
      const wav = largeClip();
      const target = server.publish(wav, "127.0.0.1");
      const transfer = await holdDownloads(t)(target.url, partial ? { range: "bytes=44-" } : {});
      t.after(() => transfer.response.destroy());
      assert.equal(transfer.response.statusCode, partial ? 206 : 200);
      if (partial) assert.equal(transfer.response.headers["content-range"], `bytes 44-${wav.length - 1}/${wav.length}`);
      await delay(350);
      assert.equal((await fetch(target.url)).status, 404);
      assert.equal((await fetch(target.url, { method: "HEAD" })).status, 404);
      transfer.resume();
      const result = await transfer.done;
      assert.equal(result.complete, true, `received ${result.body.length} bytes before close`);
      assert.deepEqual(result.body, partial ? wav.subarray(44) : wav);
    });
  }
});

test("expired in-flight clips count toward capacity until completion or disconnect", async (t) => {
  for (const disconnect of [false, true]) {
    await t.test(disconnect ? "disconnect" : "completion", async (t) => {
      const server = await startPlaybackServer({ host: "127.0.0.1", port: 0, ttlMs: 200 });
      t.after(() => server.close());
      const target = server.publish(largeClip(), "127.0.0.1");
      const transfer = await holdDownloads(t)(target.url);
      t.after(() => transfer.response.destroy());
      await delay(350);
      const small = pcmToWav(Buffer.alloc(160));
      for (let i = 0; i < 7; i++) server.publish(small, "127.0.0.1");
      assert.throws(() => server.publish(small, "127.0.0.1"), /admit/);
      if (disconnect) transfer.response.destroy();
      else transfer.resume();
      await transfer.done;
      await transfer.closed;
      server.publish(small, "127.0.0.1").revoke();
    });
  }
});

test("revoke and shutdown destroy admitted responses even after expiry", async (t) => {
  for (const shutdown of [false, true]) {
    await t.test(shutdown ? "shutdown" : "revoke", async (t) => {
      const server = await startPlaybackServer({ host: "127.0.0.1", port: 0, ttlMs: 200 });
      t.after(() => server.close());
      const target = server.publish(largeClip(), "127.0.0.1");
      const transfer = await holdDownloads(t)(target.url);
      t.after(() => transfer.response.destroy());
      await delay(350);
      if (shutdown) await server.close();
      else target.revoke();
      transfer.resume();
      assert.equal((await transfer.done).complete, false);
      if (!shutdown) assert.equal((await fetch(target.url)).status, 404);
      target.revoke(); // repeated cleanup is safe
    });
  }
});

test("admitted responses have a hard 120-second deadline independent of URL TTL", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const server = await startPlaybackServer({ host: "127.0.0.1", port: 0, ttlMs: 200 });
  t.after(() => server.close());
  const target = server.publish(largeClip(), "127.0.0.1");
  const transfer = await holdDownloads(t)(target.url);
  t.after(() => transfer.response.destroy());
  t.mock.timers.tick(200);
  assert.equal((await fetch(target.url)).status, 404);
  t.mock.timers.tick(119799);
  const small = pcmToWav(Buffer.alloc(160));
  const others = Array.from({ length: 7 }, () => server.publish(small, "127.0.0.1"));
  assert.throws(() => server.publish(small, "127.0.0.1"), /admit/);
  t.mock.timers.tick(1);
  transfer.resume();
  assert.equal((await transfer.done).complete, false);
  await transfer.closed;
  for (const clip of others) clip.revoke();
  // No retained expired clip may consume a slot after deadline cleanup.
  for (let i = 0; i < 8; i++) server.publish(pcmToWav(Buffer.alloc(160)), "127.0.0.1");
  assert.throws(() => server.publish(pcmToWav(Buffer.alloc(160)), "127.0.0.1"), /admit/);
});


test("expiry waits for the last reader and releases idle clips", async (t) => {
  const server = await startPlaybackServer({ host: "127.0.0.1", port: 0, ttlMs: 200 });
  t.after(() => server.close());
  const small = pcmToWav(Buffer.alloc(160));
  const target = server.publish(largeClip(), "127.0.0.1");
  const download = holdDownloads(t);
  const readers = await Promise.all([download(target.url), download(target.url)]);
  t.after(() => readers.forEach(({ response }) => response.destroy()));
  for (let i = 0; i < 7; i++) server.publish(small, "127.0.0.1");
  assert.throws(() => server.publish(small, "127.0.0.1"), /admit/);
  await delay(350);
  // Seven idle clips expired, but the two readers retain one shared slot.
  const others = Array.from({ length: 7 }, () => server.publish(small, "127.0.0.1"));
  readers[0].response.destroy();
  await readers[0].done;
  await readers[0].closed;
  assert.throws(() => server.publish(small, "127.0.0.1"), /admit/);
  readers[1].resume();
  assert.equal((await readers[1].done).complete, true);
  await readers[1].closed;
  server.publish(small, "127.0.0.1").revoke();
  for (const clip of others) clip.revoke();
});

test("a stalled expired transfer still hits the socket idle timeout", async (t) => {
  const server = await startPlaybackServer({ host: "127.0.0.1", port: 0, ttlMs: 200 });
  t.after(() => server.close());
  const target = server.publish(largeClip(), "127.0.0.1");
  const transfer = await holdDownloads(t)(target.url);
  t.after(() => transfer.response.destroy());
  await delay(350);
  // Node may defer a socket timeout check while its write queue progresses.
  // Observe capacity recovery before resuming, with a bound below the hard limit.
  const small = pcmToWav(Buffer.alloc(160));
  const until = Date.now() + 22_000;
  let released = false;
  while (Date.now() < until && !released) {
    const probes = [];
    try {
      for (let i = 0; i < 8; i++) probes.push(server.publish(small, "127.0.0.1"));
      released = true;
    } catch (error) {
      assert.match(error.message, /Cannot admit/);
    } finally {
      for (const clip of probes) clip.revoke();
    }
    if (!released) await delay(100);
  }
  assert.equal(released, true, "idle socket did not release its clip within 22 seconds");
  transfer.resume();
  assert.equal((await transfer.done).complete, false);
});

// Generate exact sample counts through real FFmpeg, with no files or providers.
function syntheticWav(samples) {
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", "sine=frequency=440:sample_rate=16000",
    "-af", `atrim=end_sample=${samples}`, "-c:a", "pcm_s16le", "-f", "wav", "pipe:1",
  ], { maxBuffer: 8 * 1024 * 1024, timeout: 15_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

for (const offset of [-1, 0, 1, 16_000]) {
  test(`local audio duration boundary: 90 seconds ${offset >= 0 ? "+" : "-"} ${Math.abs(offset)} samples`, async () => {
    const samples = 90 * 16_000 + offset;
    const pending = encodeAnnouncement({ audio: syntheticWav(samples), fileExtension: ".wav" });
    if (offset > 0) {
      await assert.rejects(pending, { name: "RangeError", message: /exceeds audio limit \(90 seconds for local playback\)/ });
    } else {
      const wav = await pending;
      assert.equal(wav.readUInt32LE(40), samples * 3 * 2);
      assert.equal(wav.length, 44 + samples * 3 * 2);
    }
  });
}


test("local timestamp gap cannot silently clip over-limit decoded audio", async () => {
  const audio = timestampGapM4a();
  const decoded = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "pipe",
    "-f", "mov", "-i", "pipe:0", "-map", "0:a:0", "-ac", "1",
    "-ar", "48000", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
  ], { input: audio, maxBuffer: 16 * 1024 * 1024, timeout: 15_000 });
  assert.ifError(decoded.error);
  assert.equal(decoded.status, 0, decoded.stderr.toString());
  assert.ok(decoded.stdout.length > 90 * 96000, "fixture must decode past 90 seconds");
  await assert.rejects(encodeAnnouncement({ audio, fileExtension: ".m4a" }), {
    name: "RangeError", message: /exceeds audio limit \(90 seconds for local playback\)/,
  });
});
