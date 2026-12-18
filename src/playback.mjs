import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { spawn } from "node:child_process";
import { maxPcmBytes, pcmToWav } from "./pcm.mjs";

const maxInputBytes = 8 * 1024 * 1024;
const localDurationSeconds = 90;
const localSampleRate = 48_000;
const localPcmBytes = localDurationSeconds * localSampleRate * 2;
const wavHeaderBytes = 44;
const maxLocalWavBytes = localPcmBytes + wavHeaderBytes;
const maxTransferMs = 120_000;
// Use only known, force-selected demuxers. Never hand ffmpeg a provider URL,
// filename, auto-detected playlist, or input protocol other than the pipe.
const demuxers = new Map([
  [".wav", "wav"], [".mp3", "mp3"], [".ogg", "ogg"], [".opus", "ogg"],
  [".flac", "flac"], [".aac", "aac"], [".m4a", "mov"],
]);

export async function encodeAnnouncement(input) {
  return wrapWav(await encodeSpeech(input, { sampleRate: localSampleRate, maxBytes: localPcmBytes }));
}

export async function encodeExternalWav(input) {
  return pcmToWav(await encodeSpeech(input, { sampleRate: 16_000, maxBytes: maxPcmBytes, strict: true }));
}

export async function encodeMusicCastWav(input) {
  const channels = 2;
  const maxBytes = 30 * localSampleRate * channels * 2;
  return wrapWav(await encodeSpeech(input, { sampleRate: localSampleRate, channels, maxBytes, strict: true }), channels);
}

async function encodeSpeech({ audio, fileExtension, signal }, { sampleRate, maxBytes, channels = 1, strict = false }) {
  signal?.throwIfAborted();
  const format = demuxers.get(fileExtension?.toLowerCase());
  if (!format || !Buffer.isBuffer(audio) || !audio.length || audio.length > maxInputBytes) {
    throw new TypeError("Unsupported announcement input");
  }
  return await new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "pipe",
      ...(strict ? ["-xerror"] : []),
      "-f", format, "-i", "pipe:0", "-map", "0:a:0",
      // Timestamp gaps must not hide excess audio. Decode one extra
      // PCM16 sample so the byte limit below rejects the entire reply.
      "-af", `aresample=${sampleRate},atrim=end_sample=${maxBytes / (2 * channels) + 1}`,
      "-ac", String(channels), "-ar", String(sampleRate), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
    ], { stdio: ["pipe", "pipe", "ignore"], env: { PATH: process.env.PATH } });
    const chunks = [];
    let bytes = 0;
    let failure;
    function stop(error) {
      failure ??= error;
      proc.kill("SIGKILL");
    }
    const timedOut = setTimeout(() => stop(new Error("Announcement encoding timed out")), 15_000);
    const abort = () => stop(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    proc.on("error", (error) => { failure ??= error; });
    proc.stdout.on("data", (chunk) => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        stop(new RangeError(strict ? "Announcement exceeds audio limit"
          : "Announcement exceeds audio limit (90 seconds for local playback)"));
      } else chunks.push(chunk);
    });
    proc.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") stop(error);
    });
    proc.on("close", (code) => {
      clearTimeout(timedOut);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return reject(signal.reason);
      if (failure || code !== 0 || bytes === 0) return reject(failure ?? new Error("Announcement encoding failed"));
      resolve(Buffer.concat(chunks, bytes));
    });
    proc.stdin.end(audio);
  });
}

function normalizeIp(address) {
  return address?.startsWith("::ffff:") && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
}

function rangeFor(value, length) {
  const full = [0, length - 1, false];
  if (value === undefined) return full;
  // RFC 9110 permits ignoring unsupported or invalid forms. This server
  // supports one byte range, not multipart responses. Bound parsing by the
  // HTTP header-size limit, and use BigInt to avoid integer overflow.
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return full;
  const size = BigInt(length);
  if (!match[1]) {
    const suffix = BigInt(match[2]);
    if (suffix === 0n) return null;
    return [Number(suffix >= size ? 0n : size - suffix), length - 1, true];
  }
  const from = BigInt(match[1]);
  const end = match[2] ? BigInt(match[2]) : size - 1n;
  if (match[2] && from > end) return full;
  if (from >= size) return null;
  return [Number(from), Number(end < size ? end : size - 1n), true];
}

// Bind to an explicit LAN IP, not all interfaces. Serve only in-memory
// per-turn capabilities, and only to the selected playback device IP.
export async function startPlaybackServer({ host, port, ttlMs = 45_000 }) {
  const family = isIP(host);
  if (!family || host === "0.0.0.0" || host.includes("%")
    || (family === 6 && /^0*(?::0*)*$/.test(host))
    || !Number.isInteger(port) || port < 0 || port > 65535
    || !Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 120_000) {
    throw new TypeError("Expected a concrete playback bind IP, port and bounded TTL");
  }
  let active = true;
  const clips = new Map();
  function remove(path) {
    const clip = clips.get(path);
    if (!clip) return;
    clips.delete(path);
    clearTimeout(clip.timer);
    for (const response of clip.inFlight) response.destroy();
  }
  function expire(path) {
    const clip = clips.get(path);
    if (!clip) return;
    clip.expired = true;
    // Keep admitted transfers revocable and counted against the clip budget.
    if (clip.inFlight.size === 0) remove(path);
  }
  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 8000, headersTimeout: 4000 }, (req, res) => {
    const clip = clips.get(req.url);
    const peer = normalizeIp(req.socket.remoteAddress);
    const headers = { "Cache-Control": "no-store", "Connection": "close" };
    if (!clip || clip.expired || Date.now() >= clip.expiry || peer !== clip.peer || !["GET", "HEAD"].includes(req.method)) {
      res.writeHead(404, headers).end();
      return;
    }
    const range = rangeFor(req.method === "GET" ? req.headers.range : undefined, clip.audio.length);
    if (!range) {
      res.writeHead(416, { ...headers, "Content-Range": "bytes */" + clip.audio.length }).end();
      return;
    }
    const [from, end, partial] = range;
    Object.assign(headers, {
      "Content-Type": "audio/wav", "Content-Length": end - from + 1,
      "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
    });
    if (partial) headers["Content-Range"] = "bytes " + from + "-" + end + "/" + clip.audio.length;
    if (req.method === "GET") res.once("finish", clip.onFetch);
    clip.inFlight.add(res);
    // An idle timeout alone can be kept alive indefinitely by a trickle reader.
    const deadline = setTimeout(() => res.destroy(), maxTransferMs).unref();
    res.once("close", () => {
      clearTimeout(deadline);
      clip.inFlight.delete(res);
      if (clip.inFlight.size === 0 && (clip.expired || Date.now() >= clip.expiry)) remove(req.url);
    });
    res.writeHead(partial ? 206 : 200, headers).end(req.method === "GET" ? clip.audio.subarray(from, end + 1) : undefined);
  });
  server.maxConnections = 16;
  server.setTimeout(7000, (socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const bound = server.address().port;
  const base = "http://" + (family === 6 ? "[" + host + "]" : host) + ":" + bound;
  return {
    publish(audio, address) {
      const peer = normalizeIp(address);
      if (!active || clips.size >= 8 || !isIP(peer) || !Buffer.isBuffer(audio)
        || audio.length <= 4 || audio.length > maxLocalWavBytes || audio.toString("ascii", 0, 4) !== "RIFF") {
        throw new Error("Cannot admit announcement");
      }
      const path = "/speech/" + randomBytes(24).toString("base64url") + ".wav";
      let fetched = false;
      clips.set(path, {
        onFetch() { fetched = true; },
        audio: Buffer.from(audio), peer, expiry: Date.now() + ttlMs, expired: false, inFlight: new Set(),
        timer: setTimeout(() => expire(path), ttlMs).unref(),
      });
      return { url: base + path, get fetched() { return fetched; }, revoke: () => remove(path) };
    },
    async close() {
      if (!active) return;
      active = false;
      for (const path of clips.keys()) remove(path);
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}

function wrapWav(pcm, channels = 1) {
  const h = Buffer.alloc(wavHeaderBytes);
  h.write("RIFF"); h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(localSampleRate, 24); h.writeUInt32LE(localSampleRate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
