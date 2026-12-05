import { pcmToWav } from "./pcm.mjs";

// Adapters own transport and SDK specifics. A single AbortSignal spans all stages.
export async function runVoiceTurn({ pcm, sessionKey, signal, transcribe, reply, synthesize }) {
  signal?.throwIfAborted();
  if (typeof sessionKey !== "string" || !sessionKey.trim()) throw new TypeError("Expected a device session key");
  const transcript = (await transcribe(pcmToWav(pcm), { signal })).trim();
  signal?.throwIfAborted();
  if (!transcript) return { kind: "empty-input" };

  const response = (await reply(transcript, { sessionKey, signal })).trim();
  signal?.throwIfAborted();
  if (!response) return { kind: "empty-reply" };

  const audio = await synthesize(response, { signal });
  signal?.throwIfAborted();
  if (!Buffer.isBuffer(audio) || !audio.length) throw new TypeError("No synthesized audio");
  return { kind: "audio", audio };
}
