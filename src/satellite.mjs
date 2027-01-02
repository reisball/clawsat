import { randomUUID } from "node:crypto";
import { satelliteOutput } from "./output-contract.mjs";
import { conversationSettings } from "./conversation.mjs";
import { maxPcmBytes } from "./pcm.mjs";

const sampleRate = 16000;

function voiced(data, rmsThreshold) {
  let sum = 0;
  for (let i = 0; i < data.length; i += 2) sum += data.readInt16LE(i) ** 2;
  return sum >= rmsThreshold ** 2 * (data.length / 2);
}

// One controller per authenticated connection. Firmware request IDs do not
// correlate stop/audio messages, so consume them synchronously in wire order.
export function attachSatellite({
  client, events, peer, runTurn, playback, output = satelliteOutput(), followUp = false, conversation, report = () => {},
  captureMs = 12_000, endSilenceMs = 700, responseMs = 90_000,
  minSpeechMs = 100, rmsThreshold = 350,
}) {
  const conversationMode = conversationSettings(conversation);
  const minSpeechSamples = Math.ceil(minSpeechMs * sampleRate / 1000);
  const silenceSamples = Math.ceil(endSilenceMs * sampleRate / 1000);
  const va = client.voiceAssistant;
  let active = true;
  let current;
  let clip;
  let nextConversationId;
  let nextFollowUps = 0;
  // Keep ownership independent of current: timeout/cancel ends the protocol
  // turn immediately, but its provider/encoder/output may still be settling.
  const processing = new Set();
  let drain;
  function diagnose(event, details) {
    try { report(event, details); } catch {} // Diagnostics cannot affect turn ownership or routing.
  }
  function send(event, fields = {}) {
    va.sendEvent(events[event], Object.entries(fields).map(([name, value]) => ({ name, value })));
  }
  function end(turn, outcome) {
    if (current !== turn) return;
    current = undefined;
    clearTimeout(turn.timer);
    clearTimeout(turn.candidateTimer);
    turn.chunks.length = 0;
    turn.controller.abort();
    if (outcome !== "sent") {
      nextConversationId = undefined;
      clip?.revoke();
      clip = undefined;
    }
    if (active && client.isEncrypted) {
      if (conversationMode.enabled && outcome !== "sent") {
        try { send("INTENT_END", { conversation_id: turn.id, continue_conversation: "0" }); } catch {}
      }
      if (outcome === "failed") {
        try { send("ERROR", { code: "backend-error", message: "Voice turn failed" }); } catch {}
      }
      try { send("RUN_END"); } catch {}
    }
    diagnose("turn.ended", { turnId: turn.id, outcome });
  }
  async function process(turn) {
    try {
      send("STT_VAD_END");
      const pcm = Buffer.concat(turn.chunks, turn.bytes);
      turn.chunks.length = 0;
      const { signal } = turn.controller;
      const result = await runTurn({
        pcm, signal, turnId: turn.id,
        ...(conversationMode.enabled && conversationMode.useDecisionModel ? {
          onDecision(details) { diagnose("conversation.decision", { turnId: turn.id, ...details }); },
        } : {}),
        onTranscript(text) {
          signal.throwIfAborted();
          send("STT_END", { text: text.slice(0, 500) });
          send("INTENT_START");
        },
      });
      signal.throwIfAborted();
      if (result.kind !== "audio") return end(turn, result.kind);
      if (!output.satellite) clearTimeout(turn.timer);
      const delivery = await output.play(result, signal, playback);
      if (!output.satellite) {
        diagnose("output." + output.id, { turnId: turn.id, outcome: delivery.state, errorCode: delivery.errorCode });
      }
      signal.throwIfAborted();
      if (current !== turn || !active || !client.isEncrypted) return;
      if (!output.satellite) {
        send("INTENT_END", { conversation_id: turn.id, continue_conversation: "0" });
        return end(turn, delivery.success ? "external-completed" : "failed");
      }
      clip = playback.publish(delivery.audio, peer);
      const keepListening = conversationMode.enabled
        ? result.endConversation !== true && (conversationMode.maxFollowUps === "unlimited"
          || turn.followUps < conversationMode.maxFollowUps)
        : followUp && !turn.isFollowUp;
      if (keepListening) { nextConversationId = turn.id; nextFollowUps = turn.followUps; }
      send("INTENT_END", { conversation_id: turn.id, continue_conversation: keepListening ? "1" : "0" });
      send("TTS_START", { text: result.replyText.slice(0, 500) });
      send("TTS_END", { url: clip.url });
      end(turn, "sent");
    } catch {
      end(turn, "failed");
    }
  }
  function finishCapture(turn) {
    if (turn.processing || current !== turn) return;
    if (turn.speechSamples < minSpeechSamples) return end(turn, "empty-input");
    turn.processing = true;
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => end(turn, "failed"), responseMs);
    // Register before invoking user/SDK work, even if it detaches reentrantly.
    const task = Promise.withResolvers();
    processing.add(task.promise);
    // Observe both outcomes immediately, including unexpected diagnostic errors.
    task.promise.then(() => processing.delete(task.promise), () => processing.delete(task.promise));
    process(turn).then(task.resolve, task.reject);
  }
  const request = client.on("voiceAssistantRequest", ({ start, conversationId }) => {
    if (!active || !client.isEncrypted) return;
    if (!start) {
      if (conversationMode.enabled) nextConversationId = undefined;
      if (current) end(current, "cancelled");
      return;
    }
    // Do not replay, replace, or add a second turn on an ambiguous start.
    if (current) return;
    // A protocol cancellation/timeout is not provider settlement. Keep one
    // processing slot until actual completion, even for non-cooperative TTS.
    if (processing.size) {
      try { va.respondToRequest({ error: true }); } catch {}
      return;
    }
    clip?.revoke();
    clip = undefined;
    const isFollowUp = !!nextConversationId && conversationId === nextConversationId;
    const turn = {
      id: randomUUID(), isFollowUp, followUps: isFollowUp ? nextFollowUps + 1 : 0,
      chunks: [], bytes: 0, speechSamples: 0, quietSamples: 0, candidateSamples: 0,
      controller: new AbortController(), processing: false, speechStarted: false,
      waitingForSpeech: conversationMode.enabled && isFollowUp,
    };
    nextConversationId = undefined;
    current = turn;
    turn.timer = setTimeout(() => {
      // A candidate starting just before the deadline gets one bounded VAD
      // qualification window. A click followed by silence cannot extend it.
      if (turn.waitingForSpeech && turn.speechSamples && !turn.quietSamples) {
        turn.timer = setTimeout(() => finishCapture(turn), minSpeechMs);
      } else finishCapture(turn);
    }, turn.waitingForSpeech ? conversationMode.idleTimeoutMs : captureMs);
    try {
      va.respondToRequest();
      send("RUN_START");
      send("STT_START");
      diagnose("turn.started", { turnId: turn.id });
    } catch {
      end(turn, "failed");
    }
  });
  const audio = client.on("voiceAssistantAudio", ({ data, end: last }) => {
    const turn = current;
    if (!turn || turn.processing) return;
    if (!Buffer.isBuffer(data) || data.length % 2 || data.length > maxPcmBytes) {
      end(turn, "failed");
      return;
    }
    const waiting = turn.waitingForSpeech;
    const conversationCapture = conversationMode.enabled && turn.isFollowUp;
    if (!waiting && turn.bytes + data.length > maxPcmBytes) {
      if (!conversationCapture) return end(turn, "failed");
      // The short pre-roll plus a full capture budget can reach the PCM cap.
      // Finish the valid recording at the cap instead of rejecting the question.
      data = data.subarray(0, maxPcmBytes - turn.bytes);
      last = true;
    }
    if (data.length) {
      turn.chunks.push(Buffer.from(data));
      turn.bytes += data.length;
      const samples = data.length / 2;
      const isVoiced = voiced(data, rmsThreshold);
      // Keep the entire pending utterance, including pauses between words.
      // speechSamples and trailing quietSamples alone omit those inner gaps.
      if (waiting && (turn.speechSamples || isVoiced)) turn.candidateSamples += samples;
      if (isVoiced) {
        turn.speechSamples += samples;
        turn.quietSamples = 0;
        if (!turn.speechStarted && turn.speechSamples >= minSpeechSamples) {
          turn.speechStarted = true;
          try { send("STT_VAD_START"); }
          catch { end(turn, "failed"); return; }
        }
        if (waiting && turn.speechSamples < minSpeechSamples) {
          clearTimeout(turn.candidateTimer);
          turn.candidateTimer = setTimeout(() => {
            // No subsequent microphone packets must not keep an old click
            // eligible for the deadline's short qualification window.
            if (turn.waitingForSpeech) {
              turn.speechSamples = 0;
              turn.candidateSamples = 0;
            }
          }, endSilenceMs);
        }
        if (waiting && turn.speechSamples >= minSpeechSamples) {
          clearTimeout(turn.candidateTimer);
          turn.waitingForSpeech = false;
          clearTimeout(turn.timer);
          turn.timer = setTimeout(() => finishCapture(turn), captureMs);
        }
      } else {
        turn.quietSamples += samples;
        // Discard isolated sub-threshold noises, without changing the original
        // idle deadline. Later speech must qualify on its own.
        if (waiting && turn.quietSamples >= silenceSamples) {
          clearTimeout(turn.candidateTimer);
          turn.speechSamples = 0;
          turn.candidateSamples = 0;
        }
      }
      if (waiting) {
        const keepBytes = Math.min(maxPcmBytes, (sampleRate / 5 + turn.candidateSamples) * 2);
        while (turn.bytes > keepBytes) {
          const drop = Math.min(turn.chunks[0].length, turn.bytes - keepBytes);
          if (drop === turn.chunks[0].length) turn.chunks.shift();
          else turn.chunks[0] = turn.chunks[0].subarray(drop);
          turn.bytes -= drop;
        }
      }
    }
    if (last || (conversationCapture && !turn.waitingForSpeech && turn.bytes >= maxPcmBytes)
      || (turn.speechSamples >= minSpeechSamples && turn.quietSamples >= silenceSamples)
      || (!conversationCapture && !turn.speechSamples && turn.quietSamples >= sampleRate * 5)
      || (turn.waitingForSpeech && !turn.speechSamples
        && turn.quietSamples >= sampleRate * conversationMode.idleTimeoutMs / 1000)) finishCapture(turn);
  });
  return () => {
    if (!active) return drain;
    // Publish the shared join before disposal, abort, or diagnostics can reenter.
    // Ingress is disabled synchronously below, so no new work can be admitted.
    drain = Promise.allSettled(processing);
    active = false;
    request[Symbol.dispose]();
    audio[Symbol.dispose]();
    if (current) end(current, "disconnected");
    clip?.revoke();
    clip = undefined;
    return drain;
  };
}
