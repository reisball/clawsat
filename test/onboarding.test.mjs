import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createESPHomeHandshake, EspHomeClient, PeerClosedDuringNoiseError } from "../dist/onboarding-sdk/index.js";
import { MessageType, MockTransport, pushHandshake } from "../dist/onboarding-sdk/testing/index.js";
import { onboardVoicePe, planDevice } from "../src/onboarding.mjs";

const key = Buffer.alloc(32, 27).toString("base64");
const input = { host: "192.168.3.20", serverName: "voice-fixture", mac: "123456789abc",
  id: "kitchen", location: "Kitchen", playbackHost: "192.0.2.10", playbackPort: 8744 };
const info = { name: input.serverName, macAddress: "12:34:56:78:9a:bc",
  projectName: "Nabu Casa.Home Assistant Voice PE", projectVersion: "26.4.0", esphomeVersion: "2026.3.2",
  apiEncryptionSupported: true, apiEncryptionProvisionable: true };

test("guided setup requires playback settings when adding the first local speaker to HTTP devices", () => {
  const remote = { id: "remote", host: "192.0.2.9", serverName: "voice-remote", pskEnv: "REMOTE_KEY",
    output: "http", externalAudio: { url: "https://receiver.invalid/play" } };
  const cfg = { channels: { clawsat: { devices: [remote] } } };
  assert.throws(() => planDevice(cfg, { ...input, playbackHost: undefined }), /playback IPv4/);
  const account = planDevice(cfg, input);
  assert.equal(account.playbackHost, input.playbackHost);
  assert.equal(account.playbackPort, input.playbackPort);
  assert.deepEqual(account.devices[0], remote);
  assert.equal(account.devices[1].id, input.id);
});

test("patched SDK sends request 124 with exactly 44 canonical Base64 bytes in field 1", async (t) => {
  const transport = new MockTransport();
  pushHandshake(transport);
  const client = new EspHomeClient({ host: "test.local", psk: null, reconnect: false, transportFactory: () => transport });
  t.after(() => client.disconnect());
  await client.connect();
  const result = client.setNoiseEncryptionKey(key);
  const requests = transport.outboundFrames.filter((f) => f.type === 124);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].payload, Buffer.concat([Buffer.from([0x0a, 44]), Buffer.from(key, "ascii")]));
  transport.pushInbound(MessageType.NOISE_ENCRYPTION_SET_KEY_RESPONSE, Buffer.from([8, 1]));
  assert.equal(await result, true);

  const update = new Promise((resolve) => {
    const sub = client.on("deviceInfo", () => { sub[Symbol.dispose](); resolve(); });
  });
  transport.pushInbound(MessageType.DEVICE_INFO_RESPONSE, Buffer.from([0xd0, 0x01, 0x01]));
  await update;
  assert.equal(client.deviceInfo().apiEncryptionProvisionable, true);
});

async function mockNoiseSession(announcedName, check) {
  const transport = new MockTransport();
  const logger = { debug() {}, error() {}, info() {}, warn() {} };
  const server = createESPHomeHandshake({ role: "responder", psk: Buffer.from(key, "base64"), logger });
  const send = transport.sendNoiseHandshakeFrame.bind(transport);
  transport.sendNoiseHandshakeFrame = async (frame) => {
    await send(frame);
    if (!frame.length) {
      transport.pushNoiseHandshakeFrame(Buffer.concat([Buffer.from([1]), Buffer.from(announcedName + "\0")]));
    } else {
      server.readMessage(frame.subarray(1));
      transport.pushNoiseHandshakeFrame(Buffer.concat([Buffer.from([0]), server.writeMessage()]));
    }
  };
  pushHandshake(transport, { deviceInfo: info });
  const client = new EspHomeClient({ host: "test.local", serverName: input.serverName, psk: key,
    reconnect: false, logger, transportFactory: () => transport });
  try { await check(client, transport); }
  finally {
    client.disconnect();
    server.destroy();
  }
}

test("SDK authenticates a fresh Noise session with the retained PSK over MockTransport", async () => {
  await mockNoiseSession(input.serverName, async (client, transport) => {
    await client.connect();
    assert.equal(client.isEncrypted, true);
    assert.equal(client.deviceInfo().macAddress, info.macAddress);
    assert.ok(transport.outboundFrames.every((frame) => frame.encrypted));
  });
});

test("Noise rejects the wrong announced hostname even with the right PSK", async () => {
  await mockNoiseSession("other-voice", async (client) => {
    await assert.rejects(client.connect(), { code: "SERVER_NAME_MISMATCH" });
  });
});

test("patched SDK refuses to open a fallback socket on an explicit Noise attempt", async (t) => {
  const transport = new MockTransport();
  let attempts = 0;
  transport.sendNoiseHandshakeFrame = async () => {
    throw new PeerClosedDuringNoiseError("fixture", "PEER_PLAINTEXT_DURING_NOISE");
  };
  const client = new EspHomeClient({ host: "test.local", psk: key, reconnect: false,
    transportFactory() { attempts++; return transport; } });
  t.after(() => client.disconnect());
  await assert.rejects(client.connect(), PeerClosedDuringNoiseError);
  assert.equal(attempts, 1);
  assert.equal(transport.outboundFrames.length, 0);
});

function fixture({ mode = "legacy", confirmed = true, retained, write = true,
  verify = true, deviceInfo = info, storageError, commitError, beforeAppend, bootstrapError, secondProbeError,
  assertCurrent, readbackError, corruptReadback, durabilityError, retryAfterReset = false, retryProvisioning = false, configAppearsAfterConfirm = false,
  configAppearsDuringVerification = false, deviceInput = input, store,
  cfg = { channels: { clawsat: { enabled: false, devices: [{ id: "office",
    host: "192.0.2.16", serverName: "voice-office", pskEnv: "OFFICE_PSK", followUp: true }] } } },
} = {}) {
  const events = [];
  let config = cfg;
  let bootstrapAttempts = 0;
  let applied = false;
  const configureConcurrently = () => {
    config = { channels: { clawsat: { devices: [
      { id: input.id, managedKeyMac: input.mac, serverName: input.serverName },
    ] } } };
  };
  const deps = {
    readConfig: async () => config,
    loadKey: async () => {
      if (retained) {
        events.push("load");
        if (readbackError) throw Error("unreadable");
        if (corruptReadback) return { ...retained, id: "other" };
      }
      return retained;
    },
    saveKey: async (mac, record) => {
      events.push("save");
      assert.deepEqual([mac, record], [input.mac, { key, id: input.id, serverName: input.serverName }]);
      if (storageError) throw Error("not private or already exists");
      retained = record;
    },
    append: async (data) => {
      events.push("append");
      if (commitError) throw Error("config write");
      beforeAppend?.(data);
      config = { ...config, channels: { ...config.channels, clawsat: planDevice(config, data) } };
    },
    chooseMode: async () => { events.push("choose"); return mode; },
    retryAfterReset, retryProvisioning, assertCurrent,
    confirm: async ({ mode, retryAfterReset: resetConfirmed = false, retryProvisioning: provisioningConfirmed = false }) => {
      events.push("confirm:" + (resetConfirmed ? "reset:" : provisioningConfirmed ? "provisioning:" : "") + mode);
      if (configAppearsAfterConfirm) configureConcurrently();
      return confirmed;
    },
    ensureKeyDurable: async (mac) => {
      events.push("sync");
      assert.equal(mac, input.mac);
      if (durabilityError) throw Error("fsync failed");
    },
    generate() { events.push("generate"); return key; },
    pause: async () => {},
    makeClient(options) {
      const verifier = options.psk === key;
      return {
        isEncrypted: options.psk !== null,
        async connect() {
          events.push(verifier ? "verify" : options.psk === null ? "plaintext" : "zero");
          if (verifier && configAppearsDuringVerification) configureConcurrently();
          if ((!verifier && (bootstrapError || (++bootstrapAttempts > 1 && secondProbeError))) || (verifier && (!verify || (verify === "after-send" && !applied)))) {
            throw Error("mock handshake");
          }
        },
        disconnect() { events.push("disconnect"); },
        deviceInfo: () => deviceInfo,
        capabilities: () => ({ voiceAssistant: { apiAudio: true } }),
        async setNoiseEncryptionKey(value) {
          events.push("send");
          assert.equal(verifier, false);
          assert.equal(value, (store ? await store.loadKey(input.mac) : retained).key);
          if (write === "unknown") throw Error("mock socket close");
          applied = write === true;
          return write;
        },
      };
    },
  };
  const run = () => onboardVoicePe(deviceInput, store ? { ...deps, ...store } : deps);
  return { run: () => store ? store.withKeyLock(deviceInput.mac, run) : run(),
    events, config: () => config, key: () => retained };
}

test("legacy confirmation precedes durable storage and send, then a fresh verified session precedes append", async () => {
  const app = fixture();
  const before = app.config().channels.clawsat.devices[0];
  assert.deepEqual(await app.run(), { status: "added" });
  assert.deepEqual(app.events, ["choose", "plaintext", "disconnect", "confirm:legacy",
    "plaintext", "generate", "save", "load", "send", "disconnect", "verify", "disconnect", "append"]);
  assert.deepEqual(app.config().channels.clawsat.devices, [
    before, { id: input.id, host: input.host, serverName: input.serverName, managedKeyMac: input.mac, location: input.location },
  ]);
  assert.equal(app.config().channels.clawsat.enabled, false);
  assert.equal(JSON.stringify(app.config()).includes(key), false);
});

test("modern acts only on encrypted zero PSK plus the explicit provisioning field", async () => {
  const success = fixture({ mode: "modern" });
  assert.equal((await success.run()).status, "added");
  assert.ok(success.events.includes("zero"));
  assert.ok(!success.events.includes("plaintext"));
  const absent = fixture({ mode: "modern", deviceInfo: { ...info, apiEncryptionProvisionable: undefined } });
  await assert.rejects(absent.run(), /did not report support/);
  assert.deepEqual(absent.events, ["choose", "zero", "disconnect"]);
  const nonStock = fixture({ deviceInfo: { ...info, projectVersion: "other" } });
  await assert.rejects(nonStock.run(), /did not report support/);
  assert.ok(!nonStock.events.includes("save"));
});

test("cancellation, identity mismatch, second probe, config collision and storage error never send", async () => {
  const cancelled = fixture({ confirmed: false });
  assert.equal((await cancelled.run()).status, "cancelled");
  assert.ok(!cancelled.events.includes("save"));
  for (const [options, expected] of [
    [{ deviceInfo: { ...info, macAddress: "222222222222" } }, /match the confirmed/],
    [{ secondProbeError: true }, /No fallback or key write/],
    [{ mode: "modern", bootstrapError: true }, /No fallback or key write/],
    [{ storageError: true }, /without replacing a file/],
    [{ cfg: { channels: { clawsat: { devices: [{ id: input.id }] } } } }, /existing device/],
  ]) {
    const app = fixture(options);
    await assert.rejects(app.run(), expected);
    assert.ok(!app.events.includes("send"));
    assert.ok(!app.events.includes("append"));
  }
});

test("unknown write can reconcile by fresh authentication, but failed verification keeps recovery only", async () => {
  const app = fixture({ write: "unknown", verify: false });
  await assert.rejects(app.run(), /write outcome is unknown/);
  assert.equal(app.events.filter((e) => e === "send").length, 1);
  assert.equal(app.events.filter((e) => e === "verify").length, 3);
  assert.ok(!app.events.includes("append"));
  const reconciled = fixture({ write: "unknown" });
  assert.equal((await reconciled.run()).status, "added");
  const resume = fixture({ retained: app.key() });
  assert.equal((await resume.run()).status, "added");
  assert.deepEqual(resume.events, ["load", "confirm:resume", "load", "sync", "verify", "disconnect", "append"]);
});

test("distinguishes rejection, unverified acknowledgement, and unconfirmed append", async () => {
  for (const [options, expected] of [
    [{ write: false }, /device|Voice PE rejected/],
    [{ verify: false }, /acknowledged the key/],
    [{ commitError: true }, /configuration commit was not confirmed/],
  ]) {
    const app = fixture(options);
    await assert.rejects(app.run(), expected);
    assert.equal(app.key().key, key);
    assert.equal(app.config().channels.clawsat.devices.length, 1);
  }
  const differentId = fixture({ retained: { key, id: "wrong", serverName: input.serverName } });
  await assert.rejects(differentId.run(), /different device ID/);
  assert.deepEqual(differentId.events, ["load"]);
});

test("unreadable or mismatched saved key prevents send and append", async () => {
  for (const options of [{ readbackError: true }, { corruptReadback: true }]) {
    const app = fixture(options);
    await assert.rejects(app.run(), /saved key could not be read back/);
    assert.ok(!app.events.includes("send"));
    assert.ok(!app.events.includes("append"));
  }
});

test("rejection and failed recovery give a stop path rather than a retry loop", async () => {
  const app = fixture({ write: false });
  await assert.rejects(app.run(), /If interrupted or unverified/);
  const retry = fixture({ retained: app.key(), verify: false });
  await assert.rejects(retry.run(), /Stop.*If interrupted or unverified/);
  assert.ok(!retry.events.includes("send"));
});

const retained = { key, id: input.id, serverName: input.serverName };

test("failed ordinary resume leaves the active key in place even if config now references it", async () => {
  const app = fixture({ retained, verify: false, configAppearsDuringVerification: true });
  await assert.rejects(app.run(), /Fresh encrypted verification with the retained key failed/);
  assert.equal(app.config().channels.clawsat.devices[0].managedKeyMac, input.mac);
  assert.equal(app.key(), retained);
  assert.deepEqual(app.events, ["load", "confirm:resume", "load", "sync",
    "verify", "disconnect", "verify", "disconnect", "verify", "disconnect"]);
});

test("explicit reset retry sends the same retained key once after confirmation, fresh probe and durability check", async () => {
  for (const [mode, transport] of [["modern", "zero"], ["legacy", "plaintext"]]) {
    const app = fixture({ retained, retryAfterReset: true, mode });
    assert.equal((await app.run()).status, "added");
    assert.equal(app.key(), retained);
    assert.deepEqual(app.events, ["load", "choose", transport, "disconnect", "confirm:reset:" + mode,
      transport, "load", "sync", "send", "disconnect", "verify", "disconnect", "append"]);
  }
});

test("reset retry refuses missing/mismatched retained key, unexpected bootstrap, config collision or fsync failure", async () => {
  for (const [options, expected] of [
    [{ retained: undefined }, /no retained key/],
    [{ deviceInput: { ...input, id: "another" } }, /different device ID/],
    [{ deviceInfo: { ...info, macAddress: "222222222222" } }, /match the confirmed/],
    [{ deviceInfo: { ...info, apiEncryptionProvisionable: false } }, /did not report support/],
    [{ secondProbeError: true }, /No fallback or key write/],
    [{ configAppearsAfterConfirm: true }, /existing device/],
    [{ durabilityError: true }, /confirmed durable/],
  ]) {
    const app = fixture({ retained, retryAfterReset: true, mode: "modern", ...options });
    await assert.rejects(app.run(), expected);
    assert.ok(!app.events.some((event) => ["send", "append", "generate", "save", "plaintext"].includes(event)));
  }
  const cancelled = fixture({ retained, retryAfterReset: true, confirmed: false });
  assert.equal((await cancelled.run()).status, "cancelled");
  assert.ok(!cancelled.events.includes("send"));
});

test("resume stops at fsync failure; ambiguous reset retry stops with key retained and no append", async () => {
  const resume = fixture({ retained, durabilityError: true });
  await assert.rejects(resume.run(), /confirmed durable/);
  assert.deepEqual(resume.events, ["load", "confirm:resume", "load", "sync"]);
  const retry = fixture({ retained, retryAfterReset: true, mode: "modern", write: "unknown" });
  await assert.rejects(retry.run(), /reset retry write outcome is unknown/);
  assert.equal(retry.key(), retained);
  assert.equal(retry.events.filter((event) => event === "send").length, 1);
  assert.ok(!retry.events.some((event) => ["verify", "append", "generate", "save", "plaintext"].includes(event)));
});

test("legacy setup will not connect to a public address", async () => {
  const app = fixture({ deviceInput: { ...input, host: "192.0.2.20" } });
  await assert.rejects(app.run(), /private, link-local or shared/);
  assert.deepEqual(app.events, ["choose"]);
});

test("setup and runtime trust non-writable key ancestors without changing their modes",
  { skip: process.platform === "win32" }, async (t) => {
    // Replace only the SDK adapters; exercise ClawSat's real filesystem
    // policy, durability checks and onboarding gate with ordinary directories.
    const sdk = {
      "file-lock": "export const withFileLock = (_path, _opts, run) => run()",
      "secret-file": `import { readFile, writeFile } from "node:fs/promises";
        export const readSecretFile = (file) => readFile(file, "utf8");
        export const createSecretFileAtomic = ({filePath, content, mode}) =>
          writeFile(filePath, content, {mode, flag: "wx"});`,
      "state-paths": "export const resolveStateDir = () => { throw Error('explicit state root required') }",
    };
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        const name = specifier.replace(/^openclaw\/plugin-sdk\//u, "");
        if (context.parentURL?.endsWith("/src/managed-key.mjs") && Object.hasOwn(sdk, name)) {
          return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(sdk[name]) };
        }
        return next(specifier, context);
      },
    });
    let managedKeyStore;
    try { ({ managedKeyStore } = await import("../src/managed-key.mjs")); }
    finally { hooks.deregister(); }
    const root = await mkdtemp(join(tmpdir(), "clawsat-key-policy-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const credentials = join(root, "credentials");
    await mkdir(credentials);
    await chmod(root, 0o755);
    await chmod(credentials, 0o755);
    const store = managedKeyStore(root);

    for (const dir of [root, credentials]) {
      await chmod(dir, 0o775);
      const app = fixture({ store });
      await assert.rejects(app.run(), { reason: "unsafe-parent" });
      assert.deepEqual(app.events, []);
      assert.equal((await stat(dir)).mode & 0o777, 0o775);
      await chmod(dir, 0o755);
    }

    const record = { key, id: input.id, serverName: input.serverName };
    await store.withKeyLock(input.mac, () => store.saveKey(input.mac, record));
    assert.deepEqual(await store.loadKey(input.mac), record);
    for (const dir of [root, credentials]) {
      assert.equal((await stat(dir)).mode & 0o777, 0o755);
      await chmod(dir, 0o775);
      await assert.rejects(store.loadKey(input.mac), { reason: "unsafe-parent" });
      await chmod(dir, 0o755);
    }
  });

test("rejected first key can recover explicitly without resetting or replacing the key", async () => {
  for (const mode of ["legacy", "modern"]) {
    const first = fixture({ mode, write: false, verify: false });
    await assert.rejects(first.run(), /rejected the key/);
    const ordinary = fixture({ retained: first.key(), mode, verify: false });
    await assert.rejects(ordinary.run(), /retained key failed/);
    assert.ok(!ordinary.events.includes("send"));
    assert.ok(!ordinary.events.includes("choose"));
    const recovery = fixture({ retained: first.key(), mode, retryProvisioning: true, verify: "after-send" });
    assert.equal((await recovery.run()).status, "added");
    assert.equal(recovery.key(), first.key());
    const transport = mode === "modern" ? "zero" : "plaintext";
    assert.deepEqual(recovery.events, ["load", "choose", transport, "disconnect",
      "confirm:provisioning:" + mode, transport, "load", "sync", "send",
      "disconnect", "verify", "disconnect", "append"]);
    assert.equal(recovery.events.filter((event) => event === "send").length, 1);
    assert.ok(!recovery.events.some((event) => ["save", "generate", "confirm:resume"].includes(event)));
  }
});

test("provisioning recovery refuses unsafe states before sending the retained key", async () => {
  for (const [options, expected] of [
    [{ retained: undefined }, /no retained key/],
    [{ deviceInput: { ...input, id: "another" } }, /different device ID/],
    [{ deviceInfo: { ...info, macAddress: "222222222222" } }, /match the confirmed/],
    [{ deviceInfo: { ...info, apiEncryptionProvisionable: false } }, /did not report support/],
    [{ bootstrapError: true }, /No fallback or key write/],
    [{ secondProbeError: true }, /No fallback or key write/],
    [{ configAppearsAfterConfirm: true }, /existing device/],
    [{ durabilityError: true }, /confirmed durable/],
    [{ retryAfterReset: true }, /not both/],
  ]) {
    const app = fixture({ retained, retryProvisioning: true, mode: "modern", ...options });
    await assert.rejects(app.run(), expected);
    assert.ok(!app.events.some((event) => ["send", "append", "generate", "save", "plaintext"].includes(event)));
  }
  for (const mode of ["modern", "legacy"]) {
    const cancelled = fixture({ retained, retryProvisioning: true, mode, confirmed: false });
    assert.equal((await cancelled.run()).status, "cancelled");
    assert.ok(!cancelled.events.some((event) => ["send", "append", "sync"].includes(event)));
  }
  const publicLan = fixture({ retained, retryProvisioning: true, deviceInput: { ...input, host: "192.0.2.20" } });
  await assert.rejects(publicLan.run(), /private, link-local or shared/);
  assert.deepEqual(publicLan.events, ["load", "choose"]);
  const nonStock = fixture({ retained, retryProvisioning: true, deviceInfo: { ...info, projectVersion: "other" } });
  await assert.rejects(nonStock.run(), /did not report support/);
  assert.ok(!nonStock.events.includes("send"));
});

test("recovery rejection, uncertainty and acknowledged-but-unverified remain distinct", async () => {
  for (const mode of ["modern", "legacy"]) {
    for (const [write, verify, expected] of [
      [false, false, /rejected the key/],
      ["unknown", true, /provisioning retry write outcome is unknown/],
      [true, false, /acknowledged the key/],
    ]) {
      const app = fixture({ retained, retryProvisioning: true, mode, write, verify });
      await assert.rejects(app.run(), expected);
      assert.equal(app.key(), retained);
      assert.equal(app.events.filter((event) => event === "send").length, 1);
      assert.ok(!app.events.includes("append"));
      if (write !== true) assert.ok(!app.events.includes("verify"));
      const ordinary = fixture({ retained: app.key(), mode, verify: false });
      await assert.rejects(ordinary.run(), /retained key failed/);
      assert.ok(!ordinary.events.some((event) => ["send", "choose", "save", "generate"].includes(event)));
    }
  }
});

test("current authority is checked before credential creation and device send", async () => {
  for (const stopAt of [1, 2]) {
    let calls = 0;
    const app = fixture({ assertCurrent() { if (++calls === stopAt) throw new Error("authority revoked"); } });
    await assert.rejects(app.run(), /authority revoked/);
    assert.ok(!app.events.includes("send"));
    assert.ok(!app.events.includes("append"));
    if (stopAt === 1) assert.ok(!app.events.includes("save"));
  }
});

test("an unconfirmed configuration commit retains its diagnostic cause", async () => {
  const app = fixture({ commitError: true });
  await assert.rejects(app.run(), error => {
    assert.match(error.message, /configuration commit was not confirmed/);
    assert.equal(error.cause?.message, "config write");
    return true;
  });
});

test("core rejects embedded room substitutions both at admission and configuration revalidation", async () => {
  const name = "CLAWSAT_TEST_LITERAL_ROOM", previous = process.env[name];
  process.env[name] = "synthetic-room-substitution";
  try {
    const location = "Office ${CLAWSAT_TEST_LITERAL_ROOM} east";
    const denied = fixture({ deviceInput: { ...input, location } });
    await assert.rejects(denied.run(), /environment.*template/i);
    assert.deepEqual(denied.events, []);
    const app = fixture({ deviceInput: { ...input }, beforeAppend(data) { data.location = location; } });
    const before = structuredClone(app.config());
    await assert.rejects(app.run(), error => {
      assert.match(error.message, /configuration commit was not confirmed/);
      assert.match(error.cause.message, /environment.*template/i);
      return true;
    });
    assert.deepEqual(app.config(), before);
    assert.ok(!JSON.stringify(app.config()).includes(process.env[name]));
  } finally { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; }
});
