import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { test } from "node:test";
import { validOutputConfig } from "../src/outputs.mjs";
import { resolveHttpAudio } from "../src/http-audio.mjs";
import { timestampGapM4a } from "../test-support/audio-fixtures.mjs";
import { encodeExternalWav } from "../src/playback.mjs";

test("a timestamp gap cannot hide excess audio or submit a shortened HTTP reply", async (t) => {
  const { url, calls } = await receiver(t, (_, res) => res.writeHead(500).end());
  const speech = { audio: timestampGapM4a(32, 10), fileExtension: ".m4a" };
  await assert.rejects(encodeExternalWav(speech), { name: "RangeError", message: /exceeds audio limit/ });
  const result = await resolveHttpAudio({ url }).play(speech, new AbortController().signal);
  assert.deepEqual(result, { state: "failed", success: false, errorCode: "encode_error" });
  assert.deepEqual(calls, []);
});

test("configured receiver receives one raw WAV POST and bounded authenticated status reads", async () => {
  const calls = [];
  const wav = Buffer.from("RIFF fixture");
  let reads = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push([req.method, req.url, req.headers.authorization, req.headers["content-type"], Buffer.concat(chunks)]);
    if (req.method === "POST") {
      res.writeHead(202, { Location: "./job-1" }).end();
    } else {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ state: ++reads === 1 ? "running" : "completed" }));
    }
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  try {
    await ready;
    const url = "http://127.0.0.1:" + server.address().port + "/audio";
    const client = resolveHttpAudio({ url, tokenEnv: "AUDIO_TOKEN" }, { env: { AUDIO_TOKEN: "test-token" }, encode: async () => wav, pollMs: 1 });
    assert.deepEqual(await client.play({}, new AbortController().signal), { state: "completed", success: true });
    assert.deepEqual(calls, [
      ["POST", "/audio", "Bearer test-token", "audio/wav", wav],
      ["GET", "/job-1", "Bearer test-token", undefined, Buffer.alloc(0)],
      ["GET", "/job-1", "Bearer test-token", undefined, Buffer.alloc(0)],
    ]);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("rejects cross-origin status links without a GET or POST replay", async (t) => {
  const { url, calls } = await receiver(t, (_, res) =>
    res.writeHead(202, { Location: "https://other.invalid/status" }).end());
  const outcome = await fixture(url).play({}, new AbortController().signal);
  assert.equal(outcome.errorCode, "invalid_acceptance");
  assert.deepEqual(calls, ["POST"]);
});

test("unresolved playback times out without replaying POST", async (t) => {
  const { url, calls } = await receiver(t, (req, res) => req.method === "POST"
    ? res.writeHead(202, { Location: "/status" }).end()
    : res.writeHead(200, { "Content-Type": "application/json" }).end('{"state":"queued"}'));
  const client = fixture(url, { timeoutMs: 200, pollMs: 5 });
  assert.equal((await client.play({}, new AbortController().signal)).state, "outcome_unknown");
  assert.equal(calls.filter((method) => method === "POST").length, 1);
  assert.ok(calls.includes("GET"));
});

test("target configuration requires an explicit HTTP opt-in and trusted URL", () => {
  assert.ok(validOutputConfig({ devices: [{}] }));
  assert.ok(validOutputConfig({ devices: [{ output: "http", externalAudio: { url: "https://receiver.test/play" } }] }));
  assert.ok(!validOutputConfig({ devices: [{ output: "http", externalAudio: { url: "https://user@receiver.test/play" } }] }));
  assert.ok(!validOutputConfig({ devices: [{ output: "voice_pe", externalAudio: { url: "https://receiver.test/play" } }] }));
});

async function receiver(t, respond) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.method);
    req.resume();
    respond(req, res);
  });
  server.on("connect", (_, socket) => {
    calls.push("CONNECT");
    socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { calls, url: `http://127.0.0.1:${server.address().port}/play` };
}

function fixture(url, options = {}) {
  return resolveHttpAudio({ url }, { encode: async () => Buffer.alloc(44), pollMs: 1, ...options });
}

for (const status of [200, 307, 421]) {
  test(`HTTP ${status} does not cause a second request`, async (t) => {
    const { url, calls } = await receiver(t, (_, res) => res.writeHead(status, { Location: "/status" }).end());
    assert.equal((await fixture(url).play({}, new AbortController().signal)).state, "outcome_unknown");
    assert.deepEqual(calls, ["POST"]);
  });
}

test("proxy environment does not alter the direct receiver connection", async (t) => {
  const { url, calls } = await receiver(t, (req, res) => req.method === "POST"
    ? res.writeHead(202, { Location: "/status" }).end()
    : res.writeHead(200, { "Content-Type": "application/json" }).end('{"state":"completed"}'));
  const proxy = await receiver(t, (_, res) => res.writeHead(503).end());
  const proxyOrigin = new URL(proxy.url).origin;
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { resolveHttpAudio } from ${JSON.stringify(new URL("../src/http-audio.mjs", import.meta.url).href)};
    const client = resolveHttpAudio({ url: process.argv[1] }, { encode: async () => Buffer.alloc(44), pollMs: 1 });
    console.log((await client.play({}, new AbortController().signal)).state);
  `, url], { timeout: 5000, env: { ...process.env, NODE_USE_ENV_PROXY: "1",
    HTTP_PROXY: proxyOrigin, http_proxy: proxyOrigin, HTTPS_PROXY: proxyOrigin, https_proxy: proxyOrigin, NO_PROXY: "", no_proxy: "" } });
  assert.equal(stdout.trim(), "completed");
  assert.deepEqual(calls, ["POST", "GET"]);
  assert.deepEqual(proxy.calls, []);
});

for (const phase of ["before encoding", "during encoding", "during POST", "during polling"]) {
  test(`abort ${phase} stops further requests`, async (t) => {
    const controller = new AbortController();
    const { url, calls } = await receiver(t, (req, res) => {
      if (phase === "during POST" || req.method === "GET") controller.abort();
      else res.writeHead(202, { Location: "/status" }).end();
    });
    if (phase === "before encoding") controller.abort();
    let encodes = 0;
    const client = fixture(url, { encode: async () => {
      encodes++;
      if (phase === "during encoding") controller.abort();
      return Buffer.alloc(44);
    } });
    const sending = phase === "during POST" || phase === "during polling";
    assert.equal((await client.play({}, controller.signal)).state, sending ? "outcome_unknown" : "failed");
    assert.deepEqual(calls, phase === "during POST" ? ["POST"] : phase === "during polling" ? ["POST", "GET"] : []);
    if (phase === "before encoding") assert.equal(encodes, 0);
  });
}

for (const [body, state] of [
  ["x".repeat(4097), "outcome_unknown"],
  ["not JSON", "outcome_unknown"],
  ['{"state":"unrecognized"}', "outcome_unknown"],
  ['{"state":"failed"}', "failed"],
]) {
  test(`status response ${body.slice(0, 25)} yields ${state}`, async (t) => {
    const { url, calls } = await receiver(t, (req, res) => req.method === "POST"
      ? res.writeHead(202, { Location: "/status" }).end()
      : res.writeHead(200, { "Content-Type": "application/json" }).end(body));
    assert.deepEqual(await fixture(url).play({}, new AbortController().signal).then(({ state, success }) =>
      ({ state, success })), { state, success: false });
    assert.deepEqual(calls, ["POST", "GET"]);
  });
}

test("configured token must be present and free of line breaks", () => {
  for (const token of [undefined, "test\ntoken"]) {
    assert.throws(() => resolveHttpAudio({ url: "https://receiver.test/play", tokenEnv: "AUDIO_TOKEN" },
      { env: { AUDIO_TOKEN: token } }), /invalid external audio token/);
  }
});

test("a stalled JSON response is bounded by the request deadline", async (t) => {
  const { url, calls } = await receiver(t, (req, res) => {
    if (req.method === "POST") res.writeHead(202, { Location: "/status" }).end();
    else res.writeHead(200, { "Content-Type": "application/json" }).write('{"state":');
  });
  const result = await fixture(url, { requestMs: 200, timeoutMs: 1000 }).play({}, new AbortController().signal);
  assert.equal(result.state, "outcome_unknown");
  assert.equal(result.errorCode, "transport_or_receipt_error",
    "the per-request deadline must fire before the overall output budget");
  assert.deepEqual(calls, ["POST", "GET"]);
});

test("pending HTTP output settles on its own request budget without replay", async (t) => {
  const { url, calls } = await receiver(t, () => {});
  const result = await fixture(url, { requestMs: 20, timeoutMs: 100 }).play({}, new AbortController().signal);
  assert.equal(result.state, "outcome_unknown");
  assert.equal(result.errorCode, "transport_or_receipt_error",
    "the per-request deadline must fire before the overall output budget");
  assert.deepEqual(calls, ["POST"]);
});
