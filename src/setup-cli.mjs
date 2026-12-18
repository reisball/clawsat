import { stdin, stdout, stderr } from "node:process";
import { createInterface } from "node:readline/promises";
import { mutateConfigFile, readConfigFileSnapshotForWrite } from "openclaw/plugin-sdk/config-mutation";
import { ManagedKeyError, managedKeyStore } from "./managed-key.mjs";
import { normalizeMac, onboardVoicePe, planDevice, SetupError } from "./onboarding.mjs";

export const cliDescriptor = { name: "clawsat", description: "Set up a Voice PE on your LAN.", hasSubcommands: true };

export function registerSetupCli(api) {
  api.registerCli(({ program }) => {
    program.command("clawsat").description(cliDescriptor.description)
      .command("setup").description("Interactively add or recover one Wi-Fi-connected Voice PE")
      .option("--retry-after-reset", "Reuse the retained key only after a physical reset of the same Voice PE")
      .option("--retry-provisioning", "Recheck first-key support and explicitly resend the SAME retained key without a reset")
      .action(({ retryAfterReset, retryProvisioning }) => runSetup(retryAfterReset, retryProvisioning));
  }, { descriptors: [cliDescriptor] });
}

async function readConfig() {
  const { snapshot } = await readConfigFileSnapshotForWrite();
  if (!snapshot.exists || !snapshot.valid) {
    throw new SetupError("Open and fix this OpenClaw profile's configuration first.");
  }
  return snapshot.sourceConfig;
}

async function runSetup(retryAfterReset, retryProvisioning) {
  if (process.platform === "win32") {
    stderr.write("Guided ClawSat setup requires a Linux or macOS gateway with private POSIX credential files. No device was contacted.\n");
    process.exitCode = 1;
    return;
  }
  if (!stdin.isTTY || !stdout.isTTY) {
    stderr.write("ClawSat setup requires an interactive terminal on the gateway host.\n");
    process.exitCode = 1;
    return;
  }
  const terminal = createInterface({ input: stdin, output: stdout });
  const cancellation = new AbortController();
  const cancel = () => cancellation.abort();
  // Readline close alone does not reject a pending question on EOF.
  terminal.on("SIGINT", cancel);
  terminal.on("close", cancel);
  const progress = { key: "none", device: "none", config: "none" };
  const outcome = () => [
    progress.key === "retained" ? "The protected key was retained; do not delete or replace it."
      : progress.key === "uncertain" ? "A protected key file may have been created; do not delete or replace it."
        : progress.key === "unconfirmed" ? "The protected key's retention could not be confirmed; have the gateway operator inspect the existing file or protected backup before retrying. Do not delete or replace it."
          : "No protected key was created by this run.",
    progress.device.startsWith("key-") ? "A device key request was attempted; do not assume the device is unpaired."
      : progress.device === "contacted" ? "The device was contacted, but no device key request was sent."
        : progress.device === "attempted" ? "A connection was attempted, but contact was not confirmed. No device key request was sent."
          : "No device was contacted.",
    progress.config === "written" ? "Configuration was written; check the current device list before rerunning."
      : progress.config === "uncertain" ? "The configuration commit was not confirmed; check the current device list before rerunning."
        : "No configuration was written by this run.",
  ].join(" ");
  const ask = async (prompt) => {
    cancellation.signal.throwIfAborted();
    return (await terminal.question(prompt, { signal: cancellation.signal })).trim();
  };
  const say = (line) => stdout.write(line + "\n");
  try {
    const { EspHomeClient } = await import("../dist/onboarding-sdk/index.js")
      .catch(() => { throw new SetupError("The packaged ClawSat onboarding SDK is missing or could not load."); });
    const cfg = await readConfig();
    const account = cfg.channels?.clawsat ?? {};
    say(retryAfterReset
      ? "Retry only after you physically factory-reset this same Voice PE and rejoined it to your trusted LAN."
      : retryProvisioning
        ? "Recovery rechecks the SAME Voice PE in your selected first-key mode; no reset is required if still provisionable."
        : "Use a new or freshly reset Voice PE already joined to your existing LAN.");
    say("Confirm its IPv4, hostname and MAC against your router (power-cycle or identify it physically if unsure).");
    const input = {
      host: await ask("Voice PE LAN IPv4: "),
      serverName: await ask("ESPHome hostname (without .local): "),
      mac: normalizeMac(await ask("Voice PE MAC: ")),
      id: await ask("Unique ClawSat device ID (lowercase, e.g. kitchen): "),
      location: await ask("Room name: "),
      playbackHost: account.playbackHost ?? await ask("Gateway LAN playback IPv4: "),
      playbackPort: account.playbackPort ?? Number(await ask("Gateway playback port [8744]: ") || "8744"),
    };
    planDevice(cfg, input);
    const store = managedKeyStore();
    const result = await store.withKeyLock(input.mac, () => onboardVoicePe(input, {
      makeClient: (options) => new EspHomeClient(options),
      ...store,
      retryAfterReset, retryProvisioning, readConfig,
      signal: cancellation.signal, onProgress: (change) => Object.assign(progress, change),
      append: (value) => mutateConfigFile({
        base: "source",
        afterWrite: { mode: "auto" },
        mutate(draft) {
          const account = planDevice(draft, value);
          draft.channels ??= {};
          draft.channels.clawsat = account;
        },
      }),
      async chooseMode() {
        say("Select first-key mode: 1 = Zero-PSK Noise (ESPHome 2026.7.0+ with provisioning support);");
        say("2 = stock Voice PE 26.4.0 / ESPHome 2026.3.2 (legacy plaintext). No automatic fallback.");
        const choice = await ask("Mode [1/2, anything else cancels]: ");
        return choice === "1" ? "modern" : choice === "2" ? "legacy" : null;
      },
      async confirm({ mode, retryAfterReset, retryProvisioning }) {
        say("Target: " + input.serverName + " at " + input.host + " / MAC " + input.mac + " / ID " + input.id);
        if (retryAfterReset) {
          say("This will send the SAME stored key once. Confirm you physically factory-reset this exact Voice PE and rejoined Wi-Fi.");
        }
        if (retryProvisioning) {
          say("This device just passed the selected first-key check. Explicitly approve sending the SAME stored key once, without a reset.");
          say("Setup reconnects and repeats the check after this confirmation; it never replaces the key or changes modes.");
        }
        if (mode === "legacy") {
          say("This one first-key request sends the key IN PLAINTEXT on this LAN.");
          say("Anyone able to observe or spoof traffic can learn the key or impersonate the device.");
          say("Continue only after physically confirming the new, reset or still-unpaired device and trusting this LAN. Do not retry for an already paired device.");
        } else if (mode === "modern") {
          say("The device reports first-key provisioning. Zero-PSK Noise encrypts transport but does not authenticate the device to you.");
          say("Continue only after physically confirming this is the unpaired Voice PE on your trusted LAN.");
        } else {
          say("A protected key already exists. This run only verifies the encrypted connection and, if verified, adds the configuration. It never writes a device key.");
        }
        const action = mode === "legacy" ? "SEND PLAINTEXT" : mode === "modern" ? "PAIR" : "VERIFY";
        const token = (retryAfterReset ? "RESET CONFIRMED " : retryProvisioning ? "RETRY PROVISIONING " : "") + action + " " + input.mac;
        return await ask("Type " + token + " to proceed (anything else cancels): ") === token;
      },
    })).catch((error) => {
      if (error?.code === "file_lock_timeout" || error?.code === "file_lock_stale") {
        throw new SetupError("Another setup owns this device's credential lock or the lock needs operator attention. No second setup was started.");
      }
      throw error;
    });
    if (result.status === "added") {
      say("Fresh encrypted connection verified; device added to ClawSat.");
      say("Check that the gateway has applied the configuration and the channel is enabled.");
      say("Say the wake word and a short question. Confirm you hear the reply on this Voice PE; audibility has not been tested.");
    } else {
      say("Setup cancelled. " + outcome() + ' Follow "If interrupted or unverified" in the Voice PE setup guide.');
    }
  } catch (error) {
    const local = error instanceof ManagedKeyError ? error : error?.cause ?? error;
    const reasons = {
      "state-root-required": "Setup requires an existing OpenClaw state directory, not a symlink. Open the intended profile as its gateway OS user first.",
      "unsafe-parent": "OpenClaw's state and credentials directories must be owned by this user and not writable by group or others. Have the gateway operator correct ownership and permissions.",
      "not-private": "The ClawSat credential directory or key file is not private or is not a regular directory/file. Have the gateway operator inspect credentials/clawsat: directories require mode 0700 and key files mode 0600; preserve existing keys and reject links.",
      "unreadable": "The protected ClawSat key cannot be read. Have the gateway operator restore access or a protected backup; do not replace the key.",
      "invalid-record": "The protected ClawSat key record is invalid. Have the gateway operator inspect or restore the protected backup; do not replace the key.",
    };
    const permissions = ["EACCES", "EPERM", "EROFS"].includes(local?.code);
    const message = cancellation.signal.aborted ? "Setup cancelled (input closed or interrupted)."
      : reasons[local?.reason] ?? (permissions
        ? "Setup cannot access or write the local OpenClaw profile (permissions or read-only filesystem). Have the gateway operator restore access for this OS user."
        : error instanceof SetupError ? error.message : "ClawSat setup stopped unexpectedly.");
    stderr.write(message + " " + outcome()
      + (cancellation.signal.aborted && progress.key !== "none"
        ? ' Follow "If interrupted or unverified" in the Voice PE setup guide.' : "") + '\n');
    process.exitCode = 1;
  } finally {
    terminal.off("SIGINT", cancel);
    terminal.off("close", cancel);
    terminal.close();
  }
}
