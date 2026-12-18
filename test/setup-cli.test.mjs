import { after, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const symbol = Symbol.for("clawsat.cli.fixture");
const state = "globalThis[Symbol.for('clawsat.cli.fixture')]";
const mocks = {
  "node:process": `export const stdin = {isTTY: true};
    export const stdout = {isTTY: true, write: line => ${state}.output.push(line)};
    export const stderr = {write: line => ${state}.errors.push(line)};`,
  "node:readline/promises": `
    import {createInterface as native} from "node:readline/promises";
    import {PassThrough} from "node:stream";
    export const createInterface = () => {
      const input = new PassThrough();
      const terminal = native({input, output: new PassThrough()});
      const question = terminal.question.bind(terminal);
      ${state}.interrupt = kind => kind === "eof" ? input.end() : terminal.emit("SIGINT");
      terminal.question = (prompt, options) => {
        if (${state}.cancelPrompt?.(prompt)) {
          const pending = question(prompt, options);
          queueMicrotask(() => ${state}.interrupt(${state}.cancelKind));
          return pending;
        }
        return Promise.resolve(${state}.ask(prompt));
      };
      return terminal;
    };`,
  "openclaw/plugin-sdk/config-mutation": `
    export const readConfigFileSnapshotForWrite = async () => ({snapshot: {exists: true, valid: true, sourceConfig: ${state}.config}});
    export const mutateConfigFile = async ({mutate}) => {
      ${state}.events.push("append"); mutate(${state}.config); ${state}.onAppend?.();
    };`,
  "./managed-key.mjs": `export class ManagedKeyError extends Error { constructor(reason) {super(reason); this.reason = reason;} }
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

function cliFixture(mode, approve, platform = "linux") {
  process.exitCode = 0;
  const events = [], output = [], registered = [];
  const key = Buffer.alloc(32, 27).toString("base64");
  const mac = "123456789abc";
  let applied = false, locked = false, action;
  const answers = ["192.168.3.20", "voice-fixture", mac, "kitchen", "Kitchen", mode === "modern" ? "1" : "2"];
  const f = {
    events, output, errors: [], config: { channels: { clawsat: { playbackHost: "192.168.3.10", playbackPort: 8744, devices: [] } } },
    ask(prompt) {
      if (!answers.length) {
        const prefix = f.flags?.retryAfterReset ? "RESET CONFIRMED " : "RETRY PROVISIONING ";
        assert.match(prompt, new RegExp(prefix + (mode === "modern" ? "PAIR" : "SEND PLAINTEXT") + " " + mac));
        return approve ? prefix + (mode === "modern" ? "PAIR" : "SEND PLAINTEXT") + " " + mac : "PAIR " + mac;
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
  f.registered = registered;
  // Exercise the interactive path with mocked storage on every host. The
  // real permission test below remains POSIX-only.
  f.run = async (flags = {retryProvisioning: true}) => {
    f.flags = flags;
    const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
    try {
      Object.defineProperty(process, "platform", { value: platform });
      return await action(flags);
    } finally { Object.defineProperty(process, "platform", descriptor); }
  };
  return f;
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

test("EOF and Ctrl-C at every input and first-key consent prompt terminate without writes", {timeout: 5000}, async () => {
  for (const kind of ["eof", "interrupt"]) {
    for (const target of ["LAN IPv4:", "hostname", "MAC:", "device ID", "Room name", "playback IPv4", "playback port", "Mode", "to proceed"]) {
      const cli = cliFixture("legacy", true);
      cli.config.channels.clawsat = {devices: []};
      cli.store.loadKey = async () => undefined;
      const answers = ["192.168.3.20", "voice-fixture", "123456789abc", "kitchen", "Kitchen", "192.168.3.10", "8744", "2"];
      cli.ask = () => answers.shift();
      cli.cancelKind = kind;
      cli.cancelPrompt = prompt => prompt.includes(target);
      await cli.run({});
      const message = cli.errors.join("");
      assert.match(message, /Setup cancelled.*input closed or interrupted/);
      assert.match(message, /No protected key was created by this run/);
      assert.match(message, /No configuration was written/);
      assert.equal(cli.events.includes("send"), false);
      assert.equal(cli.events.includes("append"), false);
      assert.equal(process.exitCode, 1);
    }
  }
  process.exitCode = 0;
});

test("cancelled retained-key mode and both recovery flags preserve retained state", async () => {
  for (const kind of ["eof", "interrupt", "decline"]) {
    for (const flags of [{}, {retryProvisioning: true}, {retryAfterReset: true}]) {
      const cli = cliFixture("legacy", false);
      cli.cancelKind = kind;
      cli.cancelPrompt = prompt => kind !== "decline" && prompt.includes("to proceed");
      cli.ask = prompt => {
        if (prompt.includes("to proceed")) return "cancel";
        return ["192.168.3.20", "voice-fixture", "123456789abc", "kitchen", "Kitchen", "2"][cli.answerIndex = (cli.answerIndex ?? -1) + 1];
      };
      await cli.run(flags);
      assert.match([...cli.errors, ...cli.output].join(""), /protected key was retained/);
      assert.equal(cli.events.includes("send"), false);
      assert.equal(cli.events.includes("append"), false);
    }
  }
  process.exitCode = 0;
});

test("interruption during save, key send and config commit reports actual write boundaries", async () => {
  for (const boundary of ["save", "send", "append", "uncertain-append", "uncertain-save"]) {
    const cli = cliFixture("legacy", true);
    let record;
    cli.store.loadKey = async () => record;
    cli.store.saveKey = async (_mac, value) => {
      record = value;
      cli.events.push("save");
      if (boundary.includes("save")) cli.interrupt("interrupt");
      if (boundary === "uncertain-save") throw Error("secret must not appear");
    };
    cli.ask = prompt => {
      if (prompt.includes("to proceed")) return "SEND PLAINTEXT 123456789abc";
      return ["192.168.3.20", "voice-fixture", "123456789abc", "kitchen", "Kitchen", "2"][cli.answerIndex = (cli.answerIndex ?? -1) + 1];
    };
    cli.makeClient = options => ({
      isEncrypted: options.psk !== null,
      connect: async () => {},
      disconnect: () => cli.events.push("disconnect"),
      deviceInfo: () => ({name: "voice-fixture", macAddress: "123456789abc", projectName: "Nabu Casa.Home Assistant Voice PE",
        projectVersion: "26.4.0", esphomeVersion: "2026.3.2", apiEncryptionSupported: true}),
      capabilities: () => ({voiceAssistant: {apiAudio: true}}),
      setNoiseEncryptionKey: async () => {
        cli.events.push("send");
        if (boundary === "send") { cli.interrupt("interrupt"); throw Error("secret must not appear"); }
        return true;
      },
    });
    cli.onAppend = () => {
      cli.interrupt("interrupt");
      if (boundary === "uncertain-append") throw Error("secret must not appear");
    };
    await cli.run({});
    const message = cli.errors.join("");
    assert.match(message, /Setup cancelled/);
    assert.doesNotMatch(message, /secret must not appear|no device key or configuration was written/);
    assert.ok(record);
    if (boundary === "uncertain-save") assert.match(message, /key file may have been created/);
    else assert.match(message, /protected key was retained/);
    if (boundary.includes("save")) {
      assert.equal(cli.events.includes("send"), false);
      assert.match(message, /no device key request was sent/);
    } else assert.match(message, /device key request was attempted/);
    if (boundary === "append") assert.match(message, /Configuration was written/);
    else if (boundary === "uncertain-append") assert.match(message, /configuration commit was not confirmed/);
    else assert.equal(cli.events.includes("append"), false);
  }
  process.exitCode = 0;
});

test("local credential categories never leak raw errors or suggest device configuration", async () => {
  const {ManagedKeyError} = await import(mocksUrl("./managed-key.mjs"));
  for (const reason of ["not-private", "unsafe-parent", "state-root-required", "unreadable", "invalid-record"]) {
    const cli = cliFixture("legacy", true);
    cli.store.withKeyLock = async () => { throw new ManagedKeyError(reason); };
    await cli.run({});
    assert.match(cli.errors.join(""), /gateway operator|intended profile/);
    assert.match(cli.errors.join(""), /No device was contacted/);
    assert.doesNotMatch(cli.errors.join(""), /unexpectedly|device list/);
  }
  for (const code of ["EACCES", "EPERM", "EROFS"]) {
    const cli = cliFixture("legacy", true);
    cli.store.withKeyLock = async () => { throw Object.assign(Error("sensitive path"), {code}); };
    await cli.run({});
    assert.match(cli.errors.join(""), /permissions or read-only filesystem/);
    assert.doesNotMatch(cli.errors.join(""), /sensitive path/);
  }
  process.exitCode = 0;
});
test("wrapped saveKey permission causes remain specific and preserve uncertain key-file outcome", async () => {
  const {ManagedKeyError} = await import(mocksUrl("./managed-key.mjs"));
  for (const [cause, diagnostic] of [
    [Object.assign(Error("sensitive path"), {code: "EACCES"}), /permissions or read-only filesystem/],
    [new ManagedKeyError("not-private"), /credential directory or key file is not private.*0700.*0600/],
  ]) {
    const cli = cliFixture("legacy", true);
    cli.store.loadKey = async () => undefined;
    cli.store.saveKey = async () => {
      cli.events.push("save");
      throw cause;
    };
    cli.ask = prompt => {
      if (prompt.includes("to proceed")) return "SEND PLAINTEXT 123456789abc";
      return ["192.168.3.20", "voice-fixture", "123456789abc", "kitchen", "Kitchen", "2"][cli.answerIndex = (cli.answerIndex ?? -1) + 1];
    };
    await cli.run({});
    const message = cli.errors.join("");
    assert.match(message, diagnostic);
    assert.match(message, /A protected key file may have been created; do not delete or replace it/);
    assert.match(message, /device was contacted, but no device key request was sent/);
    assert.match(message, /No configuration was written by this run/);
    assert.doesNotMatch(message, /sensitive path|unexpectedly|No protected key was created/);
    assert.deepEqual(cli.events, ["probe", "probe", "save"]);
    assert.deepEqual(cli.config.channels.clawsat.devices, []);
    assert.equal(process.exitCode, 1);
  }
  process.exitCode = 0;
});
// Exercise the real onboarding state machine through the CLI; only I/O is doubled.
function keyCheckCli(scenario) {
  const cli = cliFixture("legacy", true);
  const flags = scenario === "provisioning" ? {retryProvisioning: true}
    : scenario === "reset" ? {retryAfterReset: true} : {};
  cli.ask = prompt => {
    if (prompt.includes("to proceed")) {
      const prefix = flags.retryProvisioning ? "RETRY PROVISIONING "
        : flags.retryAfterReset ? "RESET CONFIRMED " : "";
      return prefix + (scenario === "resume" ? "VERIFY" : "SEND PLAINTEXT") + " 123456789abc";
    }
    return ["192.168.3.20", "voice-fixture", "123456789abc", "kitchen", "Kitchen", "2"][cli.answerIndex = (cli.answerIndex ?? -1) + 1];
  };
  let record = scenario === "initial" ? undefined
    : {key: Buffer.alloc(32, 27).toString("base64"), id: "kitchen", serverName: "voice-fixture"};
  let reads = 0;
  cli.store.loadKey = async () => ++reads === 1 ? record : cli.readBack(record);
  cli.store.saveKey = async (_mac, value) => { cli.events.push("save"); record = value; };
  cli.readBack = async value => value;
  cli.runScenario = () => cli.run(flags);
  return cli;
}

test("failed or mismatched second key read never claims confirmed retention, including interruption", async t => {
  t.after(() => { process.exitCode = 0; });
  for (const scenario of ["initial", "resume", "provisioning", "reset"]) {
    for (const failure of ["missing", "mismatch"]) {
      for (const interrupted of [false, true]) {
        await t.test([scenario, failure, interrupted ? "interrupted" : "settled"].join(" "), async () => {
          const cli = keyCheckCli(scenario);
          cli.readBack = async value => {
            if (interrupted) cli.interrupt("interrupt");
            return failure === "missing" ? undefined : {...value, id: "other"};
          };
          await cli.runScenario();
          const message = cli.errors.join("");
          assert.match(message, /protected key.*could not be confirmed/);
          assert.doesNotMatch(message, /protected key was retained|No protected key was created/);
          if (interrupted) assert.match(message, /Setup cancelled/);
          assert.equal(cli.events.includes("send"), false);
          assert.equal(cli.events.includes("append"), false);
          assert.equal(process.exitCode, 1);
        });
      }
    }
  }
});

test("refused bootstrap and retained verification report attempted rather than confirmed contact", async t => {
  t.after(() => { process.exitCode = 0; });
  for (const scenario of ["initial", "resume", "provisioning", "reset"]) {
    await t.test(scenario, async () => {
      const cli = keyCheckCli(scenario);
      cli.makeClient = () => ({
        connect: async () => { throw Object.assign(Error("sensitive address"), {code: "ECONNREFUSED"}); },
        disconnect() {},
      });
      // Production backoff remains intact; three refused verification attempts are bounded.
      await cli.runScenario();
      const message = cli.errors.join("");
      assert.match(message, /connection was attempted, but contact was not confirmed/);
      assert.doesNotMatch(message, /device was contacted|sensitive address/);
      assert.equal(cli.events.includes("send"), false);
      assert.equal(cli.events.includes("append"), false);
    });
  }
});

test("successful first probe remains confirmed contact when the second probe refuses", async () => {
  const cli = keyCheckCli("initial");
  const makeClient = cli.makeClient;
  let clients = 0;
  cli.makeClient = options => {
    const client = makeClient(options);
    if (++clients === 2) client.connect = async () => { throw Error("refused"); };
    return client;
  };
  await cli.runScenario();
  assert.match(cli.errors.join(""), /device was contacted, but no device key request was sent/);
  assert.equal(cli.events.includes("send"), false);
  process.exitCode = 0;
});

test("retained verification reports confirmed contact only after a successful connection", async () => {
  const cli = keyCheckCli("resume");
  cli.makeClient = () => ({
    isEncrypted: true,
    connect: async () => {},
    disconnect() {},
    deviceInfo: () => ({name: "voice-fixture", macAddress: "123456789abc",
      projectName: "Nabu Casa.Home Assistant Voice PE"}),
    capabilities: () => ({voiceAssistant: {apiAudio: true}}),
  });
  cli.onAppend = () => { throw Error("sensitive config path"); };
  await cli.runScenario();
  const message = cli.errors.join("");
  assert.match(message, /device was contacted, but no device key request was sent/);
  assert.match(message, /configuration commit was not confirmed/);
  assert.doesNotMatch(message, /contact was not confirmed|sensitive config path/);
  assert.equal(cli.events.includes("send"), false);
  process.exitCode = 0;
});

test("second-read and durability errors preserve actionable wrapped causes", async t => {
  t.after(() => { process.exitCode = 0; });
  const {ManagedKeyError} = await import(mocksUrl("./managed-key.mjs"));
  for (const scenario of ["initial", "resume", "provisioning", "reset"]) {
    for (const boundary of ["read", "durability"]) {
      if (scenario === "initial" && boundary === "durability") continue;
      for (const category of ["EACCES", "unreadable"]) {
        await t.test([scenario, boundary, category].join(" "), async () => {
          const cli = keyCheckCli(scenario);
          const cause = category === "EACCES"
            ? Object.assign(Error("sensitive path"), {code: category}) : new ManagedKeyError(category);
          if (boundary === "read") cli.readBack = async () => { throw cause; };
          else cli.store.ensureKeyDurable = async () => { throw cause; };
          await cli.runScenario();
          const message = cli.errors.join("");
          assert.match(message, category === "EACCES"
            ? /permissions or read-only filesystem/ : /protected ClawSat key cannot be read/);
          assert.match(message, /protected key.*could not be confirmed/);
          assert.doesNotMatch(message, /protected key was retained|sensitive path/);
          assert.equal(cli.events.includes("send"), false);
          assert.equal(cli.events.includes("append"), false);
        });
      }
    }
  }
});
function mocksUrl(specifier) { return "data:text/javascript," + encodeURIComponent(mocks[specifier]); }

test("real group-readable credential directory is actionable and unchanged without device contact",
  {skip: process.platform === "win32"}, async (t) => {
    const sdk = {
      "file-lock": "export const withFileLock = (_path, _options, run) => run()",
      "secret-file": "export const createSecretFileAtomic = () => {}; export const readSecretFile = () => {};",
      "state-paths": "export const resolveStateDir = () => {throw Error('explicit root required')}",
    };
    const storageHooks = registerHooks({
      resolve(specifier, context, next) {
        const name = specifier.replace(/^openclaw\/plugin-sdk\//u, "");
        if (context.parentURL?.endsWith("/src/managed-key.mjs") && Object.hasOwn(sdk, name)) {
          return {shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(sdk[name])};
        }
        return next(specifier, context);
      },
    });
    let managedKeyStore;
    try { ({managedKeyStore} = await import("../src/managed-key.mjs")); }
    finally { storageHooks.deregister(); }
    const root = await mkdtemp(join(tmpdir(), "clawsat-cli-permissions-"));
    t.after(() => rm(root, {recursive: true, force: true}));
    await mkdir(join(root, "credentials"), {mode: 0o700});
    const directory = join(root, "credentials", "clawsat");
    await mkdir(directory, {mode: 0o700});
    await chmod(directory, 0o750);
    const cli = cliFixture("legacy", true);
    cli.store = managedKeyStore(root);
    await cli.run({});
    assert.match(cli.errors.join(""), /credential directory or key file is not private/);
    assert.match(cli.errors.join(""), /0700.*0600/);
    assert.match(cli.errors.join(""), /No device was contacted/);
    assert.deepEqual(cli.events, []);
    assert.equal((await stat(directory)).mode & 0o777, 0o750);
    process.exitCode = 0;
});

test("Windows keeps its early rejection before opening prompts or key storage", async (t) => {
  t.after(() => { process.exitCode = 0; });
  const cli = cliFixture("legacy", true, "win32");
  cli.ask = () => assert.fail("Windows must not prompt");
  cli.store.withKeyLock = () => assert.fail("Windows must not access the store");
  await cli.run({});
  assert.match(cli.errors.join(""), /requires a Linux or macOS gateway.*No device was contacted/);
  assert.deepEqual(cli.events, []);
  assert.equal(cli.interrupt, undefined);
});

test("legacy and modern reset recovery retain the same key and consent token", async () => {
  for (const mode of ["modern", "legacy"]) {
    const cli = cliFixture(mode, true);
    await cli.run({retryAfterReset: true});
    assert.deepEqual(cli.events, ["probe", "probe", "sync", "send", "verify", "append"]);
    assert.match(cli.output.join(""), /physically factory-reset/);
    assert.equal(cli.errors.length, 0);
  }
});
