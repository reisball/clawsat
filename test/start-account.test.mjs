import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

// A source checkout need not install OpenClaw. Use its public package exports
// when available, or point OPENCLAW_TEST_SDK_ROOT at an existing installation.
const requireSdk = createRequire(process.env.OPENCLAW_TEST_SDK_ROOT
  ? join(process.env.OPENCLAW_TEST_SDK_ROOT, "package.json") : import.meta.url);
let sdkAvailable = true;
try { requireSdk.resolve("openclaw/plugin-sdk/channel-core"); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; sdkAvailable = false; }

const ioKey = "__clawsatStartAccountTestIO";
const io = { started: [], playback: [] };
globalThis[ioKey] = io;
let resolvingSdk = false;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (!resolvingSdk && specifier.startsWith("openclaw/plugin-sdk/")) {
      resolvingSdk = true;
      try { return { shortCircuit: true, url: pathToFileURL(requireSdk.resolve(specifier)).href }; }
      finally { resolvingSdk = false; }
    }
    if (context.parentURL === new URL("../index.mjs", import.meta.url).href) {
      const replacements = {
        "./src/native.mjs": `export async function runNativeDevice(input) {
          const io = globalThis.${ioKey}; io.started.push(input); io.onStarted?.();
          if (!input.signal.aborted) await new Promise(resolve => input.signal.addEventListener('abort', resolve, {once:true}));
        }`,
        "./src/playback.mjs": `export const encodeAnnouncement = () => { throw Error('unexpected encoding') };
          export async function startPlaybackServer(options) {
            const item = {options, closed: false}; globalThis.${ioKey}.playback.push(item);
            return {async close() { item.closed = true; }};
          }`,
      };
      if (Object.hasOwn(replacements, specifier)) return {
        shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(replacements[specifier]),
      };
    }
    return next(specifier, context);
  },
});

function assertSanitizedDiagnostics(logs, secrets) {
  const serialized = JSON.stringify(logs);
  for (const secret of secrets) {
    // JSON escapes line breaks, quotes and backslashes: compare the encoded
    // value, not raw text that cannot occur verbatim in a JSON string.
    const encoded = JSON.stringify(secret).slice(1, -1);
    assert.ok(!serialized.includes(encoded), "diagnostics must not disclose credentials or sources");
  }
}

test("sanitization assertion detects a multiline token leaked in JSON logs", () => {
  const token = "secret\ninvalid-token";
  assert.throws(() => assertSanitizedDiagnostics([{ token }], [token]), assert.AssertionError);
  assertSanitizedDiagnostics([{ reason: "http-token-invalid" }], [token]);
});

const supportsManagedKeys = process.platform !== "win32";
const key = Buffer.alloc(32, 27).toString("base64");
const envDevice = (id, host, pskEnv = "CLAWSAT_TEST_PSK") => ({ id, host, serverName: "voice-" + id, pskEnv });
const managed = { id: "managed", host: "192.0.2.2", serverName: "voice-managed", managedKeyMac: "123456789abc" };
let plugin, store;

test("offline account startup via the public SDK entry", { skip: !sdkAvailable && "OpenClaw SDK unavailable; set OPENCLAW_TEST_SDK_ROOT", timeout: 15_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "clawsat-start-"));
  const names = ["OPENCLAW_STATE_DIR", "CLAWSAT_TEST_PSK", "CLAWSAT_TEST_BAD_PSK", "CLAWSAT_TEST_TOKEN"];
  const saved = new Map(names.map(name => [name, process.env[name]]));
  t.after(async () => {
    hooks.deregister(); delete globalThis[ioKey];
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(root, { recursive: true, force: true });
  });
  process.env.OPENCLAW_STATE_DIR = root;
  process.env.CLAWSAT_TEST_PSK = key;
  const { default: entry } = await import("../index.mjs");
  // The actual SDK registers plugin + runtime in discovery mode (without CLI).
  entry.register({ registrationMode: "discovery", runtime: {}, registerCli() {},
    registerChannel({ plugin: registered }) { plugin = registered; } });
  assert.equal(plugin.id, "clawsat");
  ({ managedKeyStore: store } = await import("../src/managed-key.mjs"));
  if (supportsManagedKeys) {
    const keys = store(root);
    await keys.withKeyLock(managed.managedKeyMac, () => keys.saveKey(managed.managedKeyMac,
      { key, id: managed.id, serverName: managed.serverName }));
  }
  // Protected managed keys are POSIX-only; environment credentials are also
  // supported on native Windows and must still exercise the real startup path.
  const environmentSibling = envDevice("good", "192.0.2.4");
  const siblingSets = [[environmentSibling], ...(supportsManagedKeys ? [[managed, environmentSibling]] : [])];

  async function start(devices, expectedIds, expectedFailures = []) {
    io.started = []; io.playback = [];
    const logs = [];
    const controller = new AbortController();
    const account = { accountId: "default", enabled: true, playbackHost: "192.0.2.100", playbackPort: 8744, devices };
    const cfg = { channels: { clawsat: account } };
    assert.equal(plugin.config.isConfigured(account), true);
    // Retain a deterministic lifecycle boundary without real sockets or timers.
    const ready = Promise.withResolvers();
    io.onStarted = () => ready.resolve({ started: true });
    const pending = plugin.gateway.startAccount({ account, accountId: "default", cfg,
      abortSignal: controller.signal, log: { warn: line => logs.push(JSON.parse(line)) } });
    const outcome = pending.then(() => ({ ok: true }), error => ({ error }));
    try {
      if (expectedIds.length) {
        const admission = await Promise.race([outcome, ready.promise]);
        assert.equal(admission.error, undefined, "valid siblings must start");
        assert.deepEqual(io.started.map(input => input.device.id).sort(), [...expectedIds].sort());
        for (const input of io.started) {
          assert.equal(input.psk, key);
        }
      }
      controller.abort();
      const result = await outcome;
      if (expectedIds.length) assert.equal(result.error, undefined);
      else assert.match(result.error?.message ?? "", /No usable ClawSat device credentials/);
      assert.deepEqual(logs.map(({ deviceId, reason }) => ({ deviceId, reason })), expectedFailures);
      assertSanitizedDiagnostics(logs,
        [key, "secret-invalid-key", "secret\ninvalid-token", "CLAWSAT_TEST_BAD_PSK", "CLAWSAT_TEST_TOKEN"]);
      assert.equal(io.playback.length, expectedIds.length ? 1 : 0);
      assert.ok(io.playback.every(item => item.closed));
    } finally { controller.abort(); await outcome; delete io.onStarted; }
  }

  for (const siblings of siblingSets) {
    const siblingIds = siblings.map(device => device.id);
    for (const bad of [undefined, "secret-invalid-key"]) {
      await t.test(`isolates ${bad === undefined ? "missing" : "invalid"} environment PSK with ${siblingIds.join("+")} siblings`, async () => {
        if (bad === undefined) delete process.env.CLAWSAT_TEST_BAD_PSK; else process.env.CLAWSAT_TEST_BAD_PSK = bad;
        await start([...siblings, envDevice("bad", "192.0.2.3", "CLAWSAT_TEST_BAD_PSK")], siblingIds,
          [{ deviceId: "bad", reason: bad === undefined ? "env-key-missing" : "env-key-invalid" }]);
      });
    }
    for (const token of [undefined, "", "secret\ninvalid-token", "x".repeat(4097)]) {
      await t.test(`isolates external token (${token === undefined ? "missing" : "invalid " + token.length}) without fallback (${siblingIds.join("+")})`, async () => {
        if (token === undefined) delete process.env.CLAWSAT_TEST_TOKEN; else process.env.CLAWSAT_TEST_TOKEN = token;
        await start([...siblings, { ...envDevice("bad", "192.0.2.3"), output: "http",
          externalAudio: { url: "https://receiver.invalid/play", tokenEnv: "CLAWSAT_TEST_TOKEN" } }], siblingIds,
        [{ deviceId: "bad", reason: token === undefined ? "http-token-missing" : "http-token-invalid" }]);
      });
    }
  }
  await t.test("valid HTTP output is retained, not replaced by Voice PE output", async () => {
    process.env.CLAWSAT_TEST_TOKEN = "fixture-token";
    await start([{ ...envDevice("good", "192.0.2.4"), output: "http",
      externalAudio: { url: "https://receiver.invalid/play", tokenEnv: "CLAWSAT_TEST_TOKEN" } }], ["good"]);
    assert.equal(typeof io.started[0].externalAudio.play, "function");
  });
  await t.test("no usable credentials fails before opening playback", async () => {
    delete process.env.CLAWSAT_TEST_BAD_PSK; delete process.env.CLAWSAT_TEST_TOKEN;
    await start([envDevice("bad", "192.0.2.3", "CLAWSAT_TEST_BAD_PSK"),
      { ...envDevice("http", "192.0.2.4"), output: "http", externalAudio: { url: "https://receiver.invalid/play", tokenEnv: "CLAWSAT_TEST_TOKEN" } }], [],
    [{ deviceId: "bad", reason: "env-key-missing" }, { deviceId: "http", reason: "http-token-missing" }]);
  });
  await t.test("managed-key binding failures remain isolated", { skip: !supportsManagedKeys && "Protected managed keys require POSIX" }, async () => {
    await start([{ ...managed, id: "wrong" }, envDevice("good", "192.0.2.4")], ["good"],
      [{ deviceId: "wrong", reason: "binding-mismatch" }]);
  });
  await t.test("unexpected credential resolver errors propagate unchanged", async () => {
    const bug = new TypeError("fixture programming error");
    const device = envDevice("bad", "192.0.2.3");
    Object.defineProperty(device, "managedKeyMac", { get() {
      // configured() reads it too; only fail after that structural gate.
      if (++reads > 2) throw bug;
      return undefined;
    } });
    let reads = 0;
    io.started = []; io.playback = [];
    await assert.rejects(plugin.gateway.startAccount({ accountId: "default", cfg: {},
      account: { enabled: true, playbackHost: "192.0.2.100", playbackPort: 8744, devices: [device] },
      abortSignal: new AbortController().signal }), error => error === bug);
    assert.deepEqual(io.started, []); assert.deepEqual(io.playback, []);
  });
  await t.test("unexpected HTTP configuration access errors propagate unchanged", async () => {
    const bug = new TypeError("fixture HTTP programming error");
    let reads = 0;
    const externalAudio = { get url() {
      if (++reads > 1) throw bug;
      return "https://receiver.invalid/play";
    } };
    io.started = []; io.playback = [];
    await assert.rejects(plugin.gateway.startAccount({ accountId: "default", cfg: {},
      account: { enabled: true, playbackHost: "192.0.2.100", playbackPort: 8744,
        devices: [{ ...envDevice("bad", "192.0.2.3"), output: "http", externalAudio }] },
      abortSignal: new AbortController().signal }), error => error === bug);
    assert.deepEqual(io.started, []); assert.deepEqual(io.playback, []);
  });

});
