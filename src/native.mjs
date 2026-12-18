import { setTimeout as delay } from "node:timers/promises";
import { EspHomeClient, VoiceAssistantEvent, VoiceAssistantSubscribeFlag } from "esphome-client";
import { attachSatellite } from "./satellite.mjs";

export async function runNativeDevice({
  device, psk, signal, runTurn, playback, encode, externalAudio, report,
  makeClient = (options) => new EspHomeClient(options),
}) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(psk ?? "") || Buffer.from(psk, "base64").toString("base64") !== psk) {
    throw new TypeError("A 32-byte ESPHome Noise PSK is required");
  }
  let retryMs = 1000;
  while (!signal.aborted) {
    const client = makeClient({
      host: device.host, port: device.port || 6053, serverName: device.serverName, psk,
      reconnect: false, clientId: "ClawSat", connectTimeoutMs: 15_000,
    });
    let detach;
    let disconnect;
    const disconnected = new Promise((resolve) => {
      disconnect = client.on("disconnect", () => {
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
        report("device.refused", { outcome: "encrypted-api-audio-required" });
      } else {
        detach = attachSatellite({
          client, events: VoiceAssistantEvent, peer: device.host, runTurn, playback, encode, externalAudio,
          followUp: device.followUp, captureMs: device.captureMs, endSilenceMs: device.endSilenceMs,
          minSpeechMs: device.minSpeechMs, rmsThreshold: device.rmsThreshold, report,
        });
        client.voiceAssistant.subscribe(VoiceAssistantSubscribeFlag.API_AUDIO);
        report("device.connected", { transport: "noise", assistSubscription: "requested" });
        retryMs = 1000;
        await Promise.race([disconnected, stopped]);
        if (!signal.aborted) report("device.disconnected", {});
      }
    } catch {
      if (!signal.aborted) report("device.connect_failed", {});
    } finally {
      const drain = detach?.();
      disconnect[Symbol.dispose]();
      signal.removeEventListener("abort", onAbort);
      try { client.disconnect(); } finally { await drain; }
    }
    try { await delay(retryMs, undefined, { signal }); } catch { return; }
    retryMs = Math.min(30_000, retryMs * 2);
  }
}
