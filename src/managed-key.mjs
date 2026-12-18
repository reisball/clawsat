import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withFileLock } from "openclaw/plugin-sdk/file-lock";
import { createSecretFileAtomic, readSecretFile } from "openclaw/plugin-sdk/secret-file";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import { DEVICE_ID, KEY_MAC, validPsk } from "./onboarding.mjs";

const label = "ClawSat Voice PE setup key";
export class ManagedKeyError extends Error {
  constructor(reason) {
    super("Protected ClawSat key unavailable: " + reason);
    this.reason = reason;
  }
}

// Only expected environment credential failures are recoverable per device.
export class EnvironmentKeyError extends Error {
  constructor(reason) {
    super("Missing or invalid ESPHome Noise PSK in the configured credential source");
    this.reason = reason;
  }
}

async function ensureDirectory(dir) {
  await mkdir(dir, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (stat.mode & 0o077)) throw new ManagedKeyError("not-private");
}

async function checkKeyParent(dir, stat = undefined) {
  stat ??= await lstat(dir);
  // A writable ancestor can rename even a private child. Never chmod the
  // shared OpenClaw directories; require the profile owner to secure them.
  if (!stat.isDirectory() || stat.uid !== process.geteuid() || (stat.mode & 0o022)) {
    throw new ManagedKeyError("unsafe-parent");
  }
}

async function syncPath(path, flags) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | flags);
  try { await handle.sync(); }
  finally { await handle.close(); }
}

export function managedKeyStore(stateDir = resolveStateDir()) {
  const rootDir = resolve(stateDir);
  const credentials = join(rootDir, "credentials");
  const directory = join(credentials, "clawsat");
  function filePath(mac) {
    if (!KEY_MAC.test(mac ?? "")) throw new ManagedKeyError("invalid-record");
    return join(directory, mac + ".json");
  }
  async function loadKey(mac) {
    const file = filePath(mac);
    if (process.platform === "win32") throw new ManagedKeyError("unsupported-platform");
    try {
      await checkKeyParent(rootDir);
      await checkKeyParent(credentials);
      const parent = await lstat(directory);
      const stat = await lstat(file);
      if (!parent.isDirectory() || (parent.mode & 0o077)
        || !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) throw new ManagedKeyError("not-private");
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      if (error instanceof ManagedKeyError) throw error;
      throw new ManagedKeyError("not-private");
    }
    let raw;
    try {
      raw = await readSecretFile(file, label, { rejectSymlink: true, rejectHardlinks: true, maxBytes: 512 });
    } catch { throw new ManagedKeyError("unreadable"); }
    let record;
    try { record = JSON.parse(raw); } catch { throw new ManagedKeyError("invalid-record"); }
    if (!validPsk(record?.key) || !DEVICE_ID.test(record?.id ?? "") || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(record?.serverName ?? "")) {
      throw new ManagedKeyError("invalid-record");
    }
    return record;
  }
  async function prepareDirectories() {
    // The OpenClaw profile must already exist. Never recursively create its
    // state root (or ancestors) as part of a credential write.
    if (process.platform === "win32") throw new ManagedKeyError("unsupported-platform");
    const root = await lstat(rootDir).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      throw new ManagedKeyError("state-root-required");
    });
    if (!root.isDirectory()) throw new ManagedKeyError("state-root-required");
    await checkKeyParent(rootDir, root);
    await mkdir(credentials, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
    await checkKeyParent(credentials);
    await ensureDirectory(directory);
  }
  async function ensureKeyDurable(mac) {
    await checkKeyParent(rootDir);
    await checkKeyParent(credentials);
    await syncPath(filePath(mac), 0);
    // SDK parent sync is best effort. Require every directory entry from the
    // key up through the pre-existing state root to survive an interruption.
    for (const dir of [directory, credentials, rootDir]) {
      await syncPath(dir, constants.O_DIRECTORY);
    }
  }
  return {
    loadKey,
    ensureKeyDurable,
    async withKeyLock(mac, fn) {
      const file = filePath(mac);
      await prepareDirectories();
      return withFileLock(file, {
        stale: 0, staleRecovery: "remove-if-definitely-stale", retries: { retries: 0 },
      }, fn);
    },
    async saveKey(mac, record) {
      const file = filePath(mac);
      await prepareDirectories();
      await createSecretFileAtomic({
        rootDir: directory, filePath: file, content: JSON.stringify(record),
        mode: 0o600, dirMode: 0o700, durable: "file",
      });
      await ensureKeyDurable(mac);
    },
  };
}

export async function resolveDevicePsk(device) {
  if (device.managedKeyMac !== undefined && device.pskEnv === undefined) {
    const record = await managedKeyStore().loadKey(device.managedKeyMac);
    if (!record) throw new ManagedKeyError("missing");
    if (record.id !== device.id || record.serverName !== device.serverName) throw new ManagedKeyError("binding-mismatch");
    return record.key;
  }
  const key = device.managedKeyMac === undefined && device.pskEnv !== undefined ? process.env[device.pskEnv] : undefined;
  if (validPsk(key)) return key;
  throw new EnvironmentKeyError(key === undefined ? "env-key-missing" : "env-key-invalid");
}
