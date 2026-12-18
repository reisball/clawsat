import { isIPv4 } from "node:net";
import { defineChannelPluginEntry } from "openclaw/plugin-sdk/channel-core";
import { resolveAgentRoute } from "openclaw/plugin-sdk/routing";
import { synthesizeSpeech } from "openclaw/plugin-sdk/tts-runtime";
import { runOpenClawVoiceTurn, channel } from "./src/openclaw-turn.mjs";
import { runNativeDevice } from "./src/native.mjs";
import { encodeAnnouncement, startPlaybackServer } from "./src/playback.mjs";

import { EnvironmentKeyError, ManagedKeyError, resolveDevicePsk } from "./src/managed-key.mjs";
import { DEVICE_ID, KEY_MAC } from "./src/onboarding.mjs";
import { registerSetupAgent } from "./src/setup-agent.mjs";
import { registerSetupCli } from "./src/setup-cli.mjs";

import { HttpAudioCredentialError, resolveHttpAudio, validOutputConfig } from "./src/http-audio.mjs";

const accountId = "default";
let runtime;
const meta = {
  id: channel, label: "ClawSat", selectionLabel: "ClawSat (ESPHome Voice PE)",
  docsPath: "/channels/clawsat", blurb: "Direct ESPHome Voice PE channel.",
};

function configured(account) {
  const { devices, playbackHost, playbackPort } = account;
  if (!Array.isArray(devices) || !devices.length || devices.length > 4) return false;
  const needsPlayback = devices.some(d => d?.output !== "http");
  if (needsPlayback || playbackHost !== undefined) {
    if (!isIPv4(playbackHost) || playbackHost === "0.0.0.0") return false;
  }
  if (needsPlayback || playbackPort !== undefined) {
    if (!Number.isInteger(playbackPort) || playbackPort < 1 || playbackPort > 65535) return false;
  }
  return new Set(devices.map((d) => d?.host)).size === devices.length
    && new Set(devices.map((d) => d?.id)).size === devices.length
    && devices.every((d) => d && DEVICE_ID.test(d.id ?? "")
      && isIPv4(d.host) && d.host !== "0.0.0.0" && typeof d.serverName === "string"
      && d.serverName.length > 0 && (d.managedKeyMac === undefined
        ? /^[A-Z][A-Z0-9_]{0,79}$/.test(d.pskEnv ?? "")
        : d.pskEnv === undefined && KEY_MAC.test(d.managedKeyMac)))
    && validOutputConfig(account);
}

const plugin = {
  id: channel,
  meta,
  capabilities: { chatTypes: ["direct"] },
  config: {
    listAccountIds: (cfg) => cfg.channels?.[channel] ? [accountId] : [],
    resolveAccount: (cfg, id) => ({ ...(cfg.channels?.[channel] ?? {}), accountId: id ?? accountId }),
    isEnabled: (account) => account.accountId === accountId && account.enabled === true,
    isConfigured: configured,
  },
  gateway: {
    async startAccount(ctx) {
      if (!configured(ctx.account) || ctx.accountId !== accountId || ctx.account.enabled !== true || !runtime) {
        throw new Error("ClawSat account is not configured");
      }
      const deviceRoutes = await Promise.all(ctx.account.devices.map(async (device) => {
        const route = resolveAgentRoute({
          cfg: ctx.cfg, channel, accountId, peer: { kind: "direct", id: device.id },
          dmScope: "per-account-channel-peer",
        });
        if (route.accountId !== accountId || route.channel !== channel ||
          !route.sessionKey.endsWith(":" + channel + ":" + accountId + ":direct:" + device.id)) {
          throw new Error("ClawSat requires a distinct route per configured device");
        }
        let psk, externalAudio;
        try {
          psk = await resolveDevicePsk(device);
          externalAudio = device.output === "http" ? resolveHttpAudio(device.externalAudio) : undefined;
        }
        catch (error) {
          // Never turn unknown programming/runtime errors into skipped devices.
          if (!(error instanceof ManagedKeyError || error instanceof EnvironmentKeyError
            || error instanceof HttpAudioCredentialError)) throw error;
          const managed = error instanceof ManagedKeyError;
          ctx.log?.warn?.(JSON.stringify({
            timestamp: new Date().toISOString(), level: "warn", service: channel, event: managed ? "device.key_unavailable" : "device.credential_unavailable",
            message: managed ? "Managed device credential is unavailable" : "Device credential is unavailable", deviceId: device.id,
            reason: error.reason,
          }));
          return null;
        }
        return { device: { ...ctx.account.defaults, ...device }, route, psk, externalAudio };
      }));
      const usableRoutes = deviceRoutes.filter(Boolean);
      if (!usableRoutes.length) throw new Error("No usable ClawSat device credentials");
      const shutdown = new AbortController();
      const signal = AbortSignal.any([ctx.abortSignal, shutdown.signal]);
      signal.throwIfAborted();
      // A configured local speaker may have been skipped during credential loading.
      const playback = usableRoutes.some(({ externalAudio }) => !externalAudio)
        ? await startPlaybackServer({ host: ctx.account.playbackHost, port: ctx.account.playbackPort })
        : undefined;
      const pluginRuntime = runtime;
      const jobs = usableRoutes.map(({ device, route, psk, externalAudio }) => runNativeDevice({
        device, psk, signal, playback, externalAudio, encode: encodeAnnouncement,
        report(event, details) {
          const level = /failed|refused/.test(event) || ["failed", "outcome_unknown"].includes(details.outcome) ? "warn" : "info";
          ctx.log?.[level]?.(JSON.stringify({
            timestamp: new Date().toISOString(), level, service: channel, event, message: event.replaceAll(".", " "),
            deviceId: device.id, ...details,
          }));
        },
        runTurn({ pcm, signal, turnId, onTranscript }) {
          return runOpenClawVoiceTurn({
            api: { config: ctx.cfg, runtime: pluginRuntime }, synthesizeSpeech, accountId, route, pcm, signal, onTranscript, voicePrompt: device.voicePrompt, location: device.location,
            ctxPayload: { SessionKey: route.sessionKey, SenderId: device.id, From: channel + ":" + device.id,
              To: channel + ":" + accountId, MessageSid: turnId, Timestamp: Date.now() },
          });
        },
      }));
      try { await Promise.all(jobs); }
      finally {
        shutdown.abort();
        try { await playback?.close(); } finally { await Promise.allSettled(jobs); }
      }
    },
  },
};

export default defineChannelPluginEntry({
  id: channel, name: meta.label, description: meta.blurb, plugin,
  registerCliMetadata: registerSetupCli,
  registerFull: registerSetupAgent,
  setRuntime(value) { runtime = value; },
});
