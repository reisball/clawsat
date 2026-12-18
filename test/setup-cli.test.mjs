import { after, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const symbol = Symbol.for("clawsat.cli.fixture");
const state = "globalThis[Symbol.for('clawsat.cli.fixture')]";
const mocks = {
  "node:process": `export const stdin = {isTTY: true};
    export const stdout = {isTTY: true, write: line => ${state}.output.push(line)};
    export const stderr = {write: line => { throw Error(line) }};`,
  "node:readline/promises": `export const createInterface = () => ({
    question: async prompt => ${state}.ask(prompt), close() {}
  });`,
  "openclaw/plugin-sdk/config-mutation": `
    export const readConfigFileSnapshotForWrite = async () => ({snapshot: {exists: true, valid: true, sourceConfig: ${state}.config}});
    export const mutateConfigFile = async ({mutate}) => {
      ${state}.events.push("append"); mutate(${state}.config);
    };`,
  "./managed-key.mjs": `export class ManagedKeyError extends Error {}
    export const managedKeyStore = () => ${state}.store;`,
  "../dist/onboarding-sdk/index.js": `export class EspHomeClient {
    constructor(options) { return ${state}.makeClient(options); }
  }`,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/src/setup-cli.mjs") && Object.hasOwn(mocks, specifier)) {
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks[specifier]) };
    }
    return next(specifier, context);
  },
});
after(() => { hooks.deregister(); delete globalThis[symbol]; });
const { registerSetupCli } = await import("../src/setup-cli.mjs");

function cliFixture(mode, approve) {
  const events = [], output = [], registered = [];
  const key = Buffer.alloc(32, 27).toString("base64");
  const mac = "123456789abc";
  let applied = false, locked = false, action;
  const answers = ["192.168.3.20", "voice-fixture", mac, "kitchen", "Kitchen", mode === "modern" ? "1" : "2"];
  const f = {
    events, output, config: { channels: { clawsat: { playbackHost: "192.168.3.10", playbackPort: 8744, devices: [] } } },
    ask(prompt) {
      if (!answers.length) {
        assert.match(prompt, new RegExp("RETRY PROVISIONING " + (mode === "modern" ? "PAIR" : "SEND PLAINTEXT") + " " + mac));
        return approve ? "RETRY PROVISIONING " + (mode === "modern" ? "PAIR" : "SEND PLAINTEXT") + " " + mac : "PAIR " + mac;
      }
      return answers.shift();
    },
    store: {
      withKeyLock: async (target, run) => {
        assert.equal(target, mac);
        assert.equal(locked, false); locked = true;
        try { return await run(); } finally { locked = false; }
      },
      loadKey: async () => {
        assert.equal(locked, true);
        return {key, id: "kitchen", serverName: "voice-fixture"};
      },
      ensureKeyDurable: async () => { assert.equal(locked, true); events.push("sync"); },
      saveKey: async () => { assert.fail("Recovery must not replace the retained key"); },
    },
    makeClient(options) {
      assert.equal(locked, true);
      const verifier = options.psk === key;
      assert.equal(options.psk, verifier ? key : mode === "modern" ? Buffer.alloc(32).toString("base64") : null);
      return {
        isEncrypted: options.psk !== null,
        connect: async () => { if (verifier) assert.equal(applied, true); events.push(verifier ? "verify" : "probe"); },
        disconnect() {},
        deviceInfo: () => ({name: "voice-fixture", macAddress: mac,
          projectName: "Nabu Casa.Home Assistant Voice PE", projectVersion: "26.4.0", esphomeVersion: "2026.3.2",
          apiEncryptionSupported: true, apiEncryptionProvisionable: true}),
        capabilities: () => ({voiceAssistant: {apiAudio: true}}),
        setNoiseEncryptionKey: async value => {
          assert.equal(locked, true); assert.equal(value, key);
          events.push("send"); applied = true; return true;
        },
      };
    },
  };
  globalThis[symbol] = f;
  const builder = {
    command() { return this; }, description() { return this; },
    option(flag) { registered.push(flag); return this; },
    action(callback) { action = callback; return this; },
  };
  registerSetupCli({registerCli: callback => callback({program: builder})});
  return { ...f, registered, run: () => action({retryProvisioning: true}) };
}

test("CLI recovery retains lock, checks twice and requires mode/MAC-specific explicit consent", async () => {
  for (const mode of ["modern", "legacy"]) {
    for (const approve of [false, true]) {
      const cli = cliFixture(mode, approve);
      assert.ok(cli.registered.includes("--retry-provisioning"));
      assert.ok(cli.registered.includes("--retry-after-reset"));
      await cli.run();
      assert.deepEqual(cli.events, approve ? ["probe", "probe", "sync", "send", "verify", "append"] : ["probe"]);
      assert.match(cli.output.join(""), /SAME stored key once, without a reset/);
      if (mode === "legacy") assert.match(cli.output.join(""), /IN PLAINTEXT/);
      assert.equal(cli.config.channels.clawsat.devices.length, approve ? 1 : 0);
    }
  }
});
