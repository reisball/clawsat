import { setTimeout as delay } from "node:timers/promises";
import { lanHost, privateLanHost } from "./onboarding.mjs";
import { outputResult } from "./output-contract.mjs";
import { encodeMusicCastWav } from "./playback.mjs";
import { musicCastTransport } from "./musiccast-transport.mjs";

const busy = new Set();
const inRange = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;

export function validMusicCast(config) {
  return lanHost(config?.host) && privateLanHost(config.host)
    && (config.zone === undefined || config.zone === "main")
    && (config.volume === undefined || inRange(config.volume, 60))
    && (config.avTransportPort === undefined || inRange(config.avTransportPort, 65535))
    && Object.keys(config).every(key => ["host", "zone", "volume", "avTransportPort"].includes(key));
}

function unavailable(before, volume) {
  if (!["on", "standby"].includes(before.power) || !/^[a-z0-9_]{1,64}$/.test(before.input ?? "")
    || !inRange(before.max_volume, 60) || !Number.isInteger(before.volume)
    || before.volume < 0 || before.volume > before.max_volume
    || (volume !== undefined && volume > before.max_volume)) return "unsupported-speaker";
  if (before.mute !== false || !(volume ?? before.volume)) return "muted";
  // A stopped network player says nothing about an active line-in or Bluetooth stream.
  if (before.power === "on" && !["server", "net_radio", "usb"].includes(before.input)) return "busy";
}

const failure = (code, attempted = false) => outputResult(attempted ? "outcome_unknown" : "failed", code);

export function resolveMusicCast(config, {
  speaker = musicCastTransport(config), encode = encodeMusicCastWav,
  timeoutMs = 60_000, pollMs = 250, wait = delay,
} = {}) {
  if (!validMusicCast(config)) throw new TypeError("Invalid MusicCast settings");
  const { host, volume } = config;

  async function play(speech, signal, playback) {
    // Two satellites may share a speaker. Never queue a stale answer or let
    // simultaneous snapshots restore each other's temporary settings.
    if (busy.has(host)) return failure("busy");
    busy.add(host);
    const budget = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const undo = [];
    let clip, attempted = false, completed = false, restoreFailed = false;
    let stage = "encode";
    try {
      budget.throwIfAborted();
      const audio = await encode({ ...speech, signal: budget });
      budget.throwIfAborted();
      stage = "speaker";
      const before = await speaker.status(budget);
      const reason = unavailable(before, volume);
      if (reason) return failure(reason);
      if (await speaker.role(budget) !== "none") return failure("grouped");
      if (await speaker.playback(budget) !== "stop") return failure("busy");

      // Register compensation before each write. A timeout can mean the
      // command succeeded but the response was lost.
      if (before.power === "standby") {
        undo.push(s => speaker.power("standby", s));
        await speaker.power("on", budget);
        await wait(400, undefined, { signal: budget });
      }
      if (before.input !== "server") {
        undo.push(s => speaker.input(before.input, s));
        await speaker.input("server", budget);
        await wait(800, undefined, { signal: budget });
      }
      const ready = await speaker.status(budget);
      if (ready.power !== "on" || ready.input !== "server" || ready.mute !== false
        || ready.volume !== before.volume || await speaker.role(budget) !== "none"
        || await speaker.playback(budget) !== "stop") throw new Error("Speaker state changed");
      budget.throwIfAborted();
      stage = "transport";
      clip = playback.publish(audio, host);
      await speaker.setClip(clip.url, audio.length, budget);
      if (volume !== undefined && volume !== before.volume) {
        undo.push(s => speaker.volume(before.volume, s));
        await speaker.volume(volume, budget);
      }
      budget.throwIfAborted();
      attempted = true;
      await speaker.play(budget);
      let playing = false;
      while (!completed) {
        const state = await speaker.state(budget);
        if (state === "PLAYING") playing = true;
        else if (state === "STOPPED" && playing) completed = true;
        else if (!["TRANSITIONING", "STOPPED"].includes(state)) throw new Error("Playback interrupted");
        if (!completed) await wait(pollMs, undefined, { signal: budget });
      }
    } catch {
      stage = signal.aborted ? "cancelled" : budget.aborted ? "timeout" : stage;
    } finally {
      // Cancellation must still stop playback and restore volume before
      // switching sources. Each request has an independent 3.5 s deadline.
      try {
        try { clip?.revoke(); } catch { restoreFailed = true; }
        if (attempted && !completed) undo.push(s => speaker.stop(s));
        const cleanup = AbortSignal.timeout(15_000);
        for (const restore of undo.reverse()) {
          try { await restore(cleanup); } catch { restoreFailed = true; }
        }
      } finally { busy.delete(host); }
    }
    if (restoreFailed) return failure("restore", attempted);
    if (!completed) return failure(stage, attempted);
    return clip.fetched ? outputResult("completed") : failure("no-download", true);
  }
  return { play };
}
