import { setTimeout as delay } from "node:timers/promises";
import { EspHomeClient, VoiceAssistantEvent, VoiceAssistantSubscribeFlag } from "esphome-client";
import { attachSatellite } from "./satellite.mjs";
import { connectionReason } from "./connection-reason.mjs";

// A full maximum-backoff interval distinguishes recovery from connect/drop loops.
const STABLE_SESSION_MS = 30_000;

export async function runNativeDevice({
  device, psk, signal, runTurn, playback, output, report,
  makeClient = (options) => new EspHomeClient(options),
  now = () => performance.now(),
  wait = (ms, signal) => delay(ms, undefined, { signal }),
}) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(psk ?? "") || Buffer.from(psk, "base64").toString("base64") !== psk) {
    throw new TypeError("A 32-byte ESPHome Noise PSK is required");
  }
  let retryMs = 1000;
  while (!signal.aborted) {
    const client = makeClient({
      host: device.host, port: device.port || 6053, serverName: device.serverName, psk,
      reconnect: false, clientId: "ClawSat", connectTimeoutMs: 15_000,
      // SDK defaults can log raw frame payloads/errors; diagnostics use report only.
      logger: { debug() {}, error() {}, info() {}, warn() {} },
    });
    let detach;
    let disconnect;
    let disconnectedAt;
    const disconnected = new Promise((resolve) => {
      disconnect = client.on("disconnect", () => {
        disconnectedAt ??= now();
        detach?.();
        resolve();
      });
      if (signal.aborted) resolve();
    });
    let onAbort;
    const stopped = new Promise((resolve) => {
      onAbort = () => {
        detach?.();
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) resolve();
    });
    try {
      await client.connect({ signal });
      signal.throwIfAborted();
      if (!client.isEncrypted || !client.capabilities().voiceAssistant.apiAudio) {
        report("device.refused", {
          outcome: "encrypted-api-audio-required",
          reason: client.isEncrypted ? "unsupported-capability" : "encryption-required",
        });
      } else {
        detach = attachSatellite({
          client, events: VoiceAssistantEvent, peer: device.host, runTurn, playback, output,
          followUp: device.followUp, conversation: device.conversation, captureMs: device.captureMs, endSilenceMs: device.endSilenceMs,
          minSpeechMs: device.minSpeechMs, rmsThreshold: device.rmsThreshold, report,
        });
        const connectedAt = now();
        client.voiceAssistant.subscribe(VoiceAssistantSubscribeFlag.API_AUDIO);
        report("device.connected", { transport: "noise", assistSubscription: "requested" });
        await Promise.race([disconnected, stopped]);
        // Observe transport lifetime, not time spent draining a disconnected turn.
        if (!signal.aborted && disconnectedAt - connectedAt >= STABLE_SESSION_MS) retryMs = 1000;
        if (!signal.aborted) report("device.disconnected", {});
      }
    } catch (error) {
      if (!signal.aborted) report("device.connect_failed", { reason: connectionReason(error) });
    } finally {
      const drain = detach?.();
      disconnect[Symbol.dispose]();
      signal.removeEventListener("abort", onAbort);
      try { client.disconnect(); } finally { await drain; }
    }
    if (signal.aborted) return;
    try { await wait(retryMs, signal); } catch { return; }
    retryMs = Math.min(30_000, retryMs * 2);
  }
}
