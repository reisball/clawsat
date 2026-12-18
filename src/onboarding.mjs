import { randomBytes } from "node:crypto";
import { isIPv4 } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export const DEVICE_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const KEY_MAC = /^[0-9a-f]{12}$/;
const SERVER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/;
const ZERO_PSK = Buffer.alloc(32).toString("base64");
const PROJECT = "Nabu Casa.Home Assistant Voice PE";
const TIMEOUT = 8_000;
const silent = () => {};

export function validPsk(key) {
  return typeof key === "string" && /^[A-Za-z0-9+/]{43}=$/.test(key)
    && Buffer.from(key, "base64").toString("base64") === key && key !== ZERO_PSK;
}

export function normalizeMac(value) {
  if (typeof value !== "string" || !/^(?:[0-9a-f]{12}|[0-9a-f]{2}(?::[0-9a-f]{2}){5})$/i.test(value)) return "";
  return value.replaceAll(":", "").toLowerCase();
}

export function lanHost(host) {
  if (!isIPv4(host)) return false;
  const first = Number(host.split(".")[0]);
  return first > 0 && first !== 127 && first < 224;
}

export function privateLanHost(host) {
  const [a, b] = host.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

const recovery = 'Stop and follow "If interrupted or unverified" in the Voice PE setup guide.';

export class SetupError extends Error {}

export function planDevice(cfg, input) {
  const { host, serverName, mac, id, location, playbackHost, playbackPort } = input;
  // Config environment expansion must never turn approved room text into an
  // unapproved value (location later becomes part of the device system prompt).
  if (typeof location === "string" && location.includes("${"))
    throw new SetupError("Room names must be literal text; environment templates are not allowed.");
  if (!lanHost(host) || !SERVER_NAME.test(serverName ?? "") || !KEY_MAC.test(mac ?? "")
      || !DEVICE_ID.test(id ?? "") || typeof location !== "string" || !location || location.length > 100 || /\p{C}/u.test(location)) {
    throw new SetupError("Provide a LAN IPv4 address, ESPHome hostname, MAC, unique device ID and room name.");
  }
  const account = cfg.channels?.clawsat ?? {};
  if (!Array.isArray(account.devices ?? [])) throw new SetupError("Fix the existing ClawSat devices configuration first.");
  const devices = account.devices ?? [];
  if (devices.some((d) => d.id === id || d.host === host || d.managedKeyMac === mac
    || d.serverName.toLowerCase() === serverName.toLowerCase())) {
    throw new SetupError("An existing device has that ID, address, name or MAC. No credential will be replaced.");
  }
  if (devices.length >= 4) throw new SetupError("ClawSat already has four devices.");
  if ((account.playbackHost !== undefined && account.playbackHost !== playbackHost)
    || (account.playbackPort !== undefined && account.playbackPort !== playbackPort)) {
    throw new SetupError("The configured playback address changed. Restart setup with the current configuration.");
  }
  if (!lanHost(playbackHost) || !Number.isInteger(playbackPort) || playbackPort < 1 || playbackPort > 65535) {
    throw new SetupError("Provide a gateway LAN playback IPv4 address and a port from 1 to 65535.");
  }
  return {
    ...account,
    enabled: account.enabled ?? true,
    playbackHost,
    playbackPort,
    devices: [...devices, { id, host, serverName, managedKeyMac: mac, location }],
  };
}

function identify(client, input, encrypted) {
  const info = client.deviceInfo();
  if (client.isEncrypted !== encrypted || !client.capabilities().voiceAssistant.apiAudio
      || info?.projectName !== PROJECT || info.name !== input.serverName
      || normalizeMac(info.macAddress) !== input.mac || info.usesPassword === true) {
    throw new SetupError("The connection did not match the confirmed Voice PE identity, API audio, or requested transport.");
  }
  return info;
}

function openClient(makeClient, input, psk) {
  return makeClient({
    host: input.host, serverName: input.serverName, port: 6053, psk,
    reconnect: false, connectTimeoutMs: TIMEOUT, clientId: "ClawSat Setup",
    logger: { debug: silent, error: silent, info: silent, warn: silent },
  });
}

async function verified(makeClient, input, psk, pause, signal, connectionProgress) {
  for (let attempt = 0; attempt < 3; attempt++) {
    signal?.throwIfAborted();
    if (attempt) await pause(500 * attempt);
    signal?.throwIfAborted();
    const client = openClient(makeClient, input, psk);
    try {
      connectionProgress(false);
      await client.connect({ signal: AbortSignal.timeout(TIMEOUT) });
      connectionProgress(true);
      identify(client, input, true);
      return true;
    } catch (error) {
      // A connected but mismatched identity is not a transient startup failure.
      if (error instanceof SetupError) return false;
    } finally { client.disconnect(); }
  }
  return false;
}

// Callers must hold the managed-key lock for this entire operation, including
// confirmation. Front ends provide target-specific consent via confirm; no
// retained credential or failed authentication implicitly authorizes a resend.
export async function onboardVoicePe(input, {
  makeClient, readConfig, append, loadKey, saveKey, ensureKeyDurable, chooseMode, confirm,
  retryAfterReset = false, retryProvisioning = false, assertCurrent = () => {},
  generate = () => randomBytes(32).toString("base64"), pause = delay,
  signal, onProgress = silent,
}) {
  // Cancel only at settled boundaries, never race a key/config write against
  // the signal. Report attempts before awaiting so failures remain conservative.
  const checkpoint = () => signal?.throwIfAborted();
  let contacted = false, keyRequestAttempted = false;
  const connectionProgress = (confirmed) => {
    contacted ||= confirmed;
    // Keep confirmed contact across retries, and never hide an attempted key write.
    if (!keyRequestAttempted) onProgress({ device: contacted ? "contacted" : "attempted" });
  };
  checkpoint();
  if (retryAfterReset && retryProvisioning) {
    throw new SetupError("Choose either provisioning recovery or reset recovery, not both. No request was sent.");
  }
  const retry = retryAfterReset || retryProvisioning;
  planDevice(await readConfig(), input);
  let retained;
  try { retained = await loadKey(input.mac); }
  catch (cause) { throw new SetupError("The protected setup key could not be read. No request was sent.", { cause }); }
  if (retained) onProgress({ key: "retained" });
  checkpoint();
  let key = retained?.key;
  let outcome;
  async function checkRetainedKey() {
    assertCurrent();
    onProgress({ key: "unconfirmed" });
    try {
      const current = await loadKey(input.mac);
      if (current?.key !== key || current.id !== input.id || current.serverName !== input.serverName) throw new Error();
      await ensureKeyDurable(input.mac);
    } catch (cause) {
      throw new SetupError("The retained key could not be matched and confirmed durable. No key was sent. " + recovery, { cause });
    }
    onProgress({ key: "retained" });
  }
  if (retained) {
    if (!validPsk(key) || retained.id !== input.id || retained.serverName !== input.serverName) {
      throw new SetupError("The retained setup key belongs to a different device ID or hostname ("
        + retained.id + " / " + retained.serverName + "). No request was sent. " + recovery);
    }
  }
  if (retry && !retained) {
    throw new SetupError("There is no retained key for this device. No request was sent. " + recovery);
  }
  if (retained && !retry) {
    if (!await confirm({ mode: "resume", input })) return { status: "cancelled" };
    checkpoint();
    await checkRetainedKey();
    outcome = "retained";
  } else {
    const mode = await chooseMode();
    checkpoint();
    if (mode !== "legacy" && mode !== "modern") return { status: "cancelled" };
    if (mode === "legacy" && !privateLanHost(input.host)) {
      throw new SetupError("Legacy plaintext setup requires a private, link-local or shared (CGNAT) IPv4 address. No connection was attempted.");
    }
    const bootstrapPsk = mode === "modern" ? ZERO_PSK : null;
    async function probe(client) {
      checkpoint();
      connectionProgress(false);
      try { await client.connect({ signal: AbortSignal.timeout(TIMEOUT) }); }
      catch { throw new SetupError("Could not connect in the selected mode. No fallback or key write was attempted."); }
      connectionProgress(true);
      const info = identify(client, input, mode === "modern");
      if (mode === "modern" ? info.apiEncryptionProvisionable !== true
        : info.projectVersion !== "26.4.0" || info.esphomeVersion !== "2026.3.2" || info.apiEncryptionSupported !== true) {
        throw new SetupError("This device did not report support for the selected first-key setup mode. No request was sent.");
      }
    }
    const inspected = openClient(makeClient, input, bootstrapPsk);
    try { await probe(inspected); }
    finally { inspected.disconnect(); }
    checkpoint();
    if (!await confirm({ mode, input, retryAfterReset, retryProvisioning })) return { status: "cancelled" };
    checkpoint();

    planDevice(await readConfig(), input);
    // Don't retain a bootstrap session across a human prompt. A fresh probe
    // refuses a device which has since acquired a key.
    const client = openClient(makeClient, input, bootstrapPsk);
    try {
      await probe(client);
      checkpoint();
      if (retained) {
        await checkRetainedKey();
      } else {
        key = generate();
        if (!validPsk(key)) throw new SetupError("No valid random key was generated. No request was sent.");
        assertCurrent();
        checkpoint();
        onProgress({ key: "uncertain" });
        try { await saveKey(input.mac, { key, id: input.id, serverName: input.serverName }); }
        catch (cause) { throw new SetupError("Could not durably create the protected key without replacing a file. No request was sent; inspect the protected key before rerunning.", { cause }); }
        onProgress({ key: "retained" });
        checkpoint();
        onProgress({ key: "unconfirmed" });
        try {
          const saved = await loadKey(input.mac);
          if (saved?.key !== key || saved.id !== input.id || saved.serverName !== input.serverName) throw new Error();
        } catch (cause) {
          throw new SetupError("The saved key could not be read back and matched. No key was sent. " + recovery, { cause });
        }
        onProgress({ key: "retained" });
      }
      assertCurrent();
      checkpoint();
      keyRequestAttempted = true;
      onProgress({ device: "key-uncertain" });
      try {
        outcome = await client.setNoiseEncryptionKey(key, { timeoutMs: 5_000 }) === true ? "acknowledged" : "rejected";
      } catch {
        outcome = "unknown";
      }
      onProgress({ device: "key-" + outcome });
    } finally { client.disconnect(); }
  }

  checkpoint();
  if (outcome === "rejected") {
    throw new SetupError("The Voice PE rejected the key request. Configuration is unchanged and the protected key was retained. Explicit provisioning recovery can recheck this same device without a reset. " + recovery);
  }
  if (retry && outcome === "unknown") {
    throw new SetupError("The " + (retryAfterReset ? "reset" : "provisioning") + " retry write outcome is unknown. Configuration is unchanged and the protected key was retained. " + recovery);
  }
  assertCurrent();
  if (!await verified(makeClient, input, key, pause, signal, connectionProgress)) {
    const message = outcome === "acknowledged" ? "The device acknowledged the key, but fresh encrypted verification failed."
      : outcome === "unknown" ? "The write outcome is unknown and fresh encrypted verification failed."
        : "Fresh encrypted verification with the retained key failed.";
    throw new SetupError(message + " Configuration is unchanged. " + recovery);
  }
  assertCurrent();
  checkpoint();
  onProgress({ config: "uncertain" });
  try { await append(input); }
  catch (cause) {
    throw new SetupError("The device was verified over encrypted API, but the configuration commit was not confirmed. Check the current device list before rerunning. The protected key was retained.", { cause });
  }
  onProgress({ config: "written" });
  checkpoint();
  return { status: "added" };
}
