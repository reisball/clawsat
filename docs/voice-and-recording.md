# Voice and recording options

[Documentation](README.md) · [Configuration reference](configuration.md#voice-options)

Start with a short question at normal volume. If the device wakes but misses the first words, check [turn events](diagnostics.md#trace-a-missing-reply) before adjusting sensitivity. ClawSat cannot change the device's wake word.

## Adjust one room

Merge the following example into `channels.clawsat`. Replace the example addresses, hostname, ID and credential variable name. Preserve the other entries in your device list. This example makes short, quiet requests easier to capture in one room while sharing a prompt across devices.

```json
{
  "enabled": true,
  "playbackHost": "192.0.2.10",
  "playbackPort": 8744,
  "defaults": {
    "voicePrompt": "Reply in short spoken sentences. Read numbers and abbreviations aloud.",
    "captureMs": 12000,
    "endSilenceMs": 700
  },
  "devices": [
    {
      "id": "lab-voice",
      "host": "192.0.2.20",
      "serverName": "lab-voice",
      "pskEnv": "LAB_VOICE_NOISE_PSK",
      "location": "Test room",
      "minSpeechMs": 80,
      "rmsThreshold": 280,
      "followUp": true
    }
  ]
}
```

Per-device fields override `defaults`. An empty `voicePrompt` clears an inherited prompt. The agent receives the prompt and optional `location` separately from the transcript. A room name grants no permissions and does not bind a TV or choose an agent.

## Tune the microphone

The detector compares the root mean square (RMS) level of each 16 kHz mono PCM16 frame with a threshold. Speech duration accumulates across voiced frames. Change one value at a time and repeat the same test phrase.

| Symptom | Setting to try | Trade-off |
| --- | --- | --- |
| Quiet words are missed | Lower `rmsThreshold` from 350 | More background noise counts as speech. The units are PCM amplitude, not decibels. |
| A brief answer is discarded | Lower `minSpeechMs` from 100 | Short noises can pass too. |
| A pause ends the question | Increase `endSilenceMs` from 700 | The answer takes longer to start. |
| Longer questions end early | Raise `captureMs` from 12,000, up to 30,000 | The hard limit increases, while silence detection still applies. |

Five seconds of initial silence with no voiced samples can end capture early. A shorter capture timer or the device's end-of-stream signal can also end recording. See the [complete ranges](configuration.md#voice-options).

## Follow-up questions

On `voice_pe` output, set `followUp` to `true` to allow one hands-free follow-up after the first spoken reply. The device must return the matching conversation ID. The follow-up stays in the same agent session. After that, say the wake word again. The default is off. HTTP or [MusicCast](musiccast.md) output always ends the conversation without requesting a follow-up.

## Conversation mode

Development feature for the next release: enable `conversation` on an individual device using the `voice_pe` output (also the default output). It is disabled by default and is separate from the existing one-time `followUp` option. An enabled conversation takes precedence over that option; disabling it restores the original behavior. HTTP and MusicCast do not support this mode and reject enabled configuration rather than silently ignoring it.

Merge this object into one existing device entry; preserve its address, credentials and other settings:

```json
{
  "conversation": {
    "enabled": true,
    "maxFollowUps": "unlimited",
    "idleTimeoutMs": 3000,
    "endDetection": "both",
    "endPhrases": ["That is all for now", "Good night"]
  }
}
```

A wake word starts the first turn. Each successful spoken reply may request another recording without a wake word. `maxFollowUps` counts **additional recordings**, not the initial request: `1` allows two turns total, `3` allows four, and `0` requests no additional recording. The default is three additional rounds; `"unlimited"` removes the round count, not the quiet timeout. A request without the armed matching conversation ID starts a fresh round budget. If firmware reuses that ID for a new wake, ClawSat treats it as a continuation. The OpenClaw agent session and its context remain the same; ending hands-free mode does not delete conversation history.

`idleTimeoutMs` is the maximum initial silence **after a follow-up recording starts**, including when no audio packets arrive. It defaults to 3,000 ms; an explicitly configured value still takes precedence. It does not run while the reply is being generated or played. Speech qualifying under `minSpeechMs` switches back to the normal `captureMs` budget and `endSilenceMs` end-of-speech detection. A shorter isolated noise does not replace the quiet deadline. Speech starting immediately before that deadline gets one `minSpeechMs` qualification window; otherwise listening stops. Waiting audio retains only a 200 ms pre-roll plus the full pending speech candidate, including pauses between its words, not the whole initial silence period. Qualified follow-ups finish at the 30-second PCM cap rather than failing if the pre-roll and capture budget reach it. Silence, empty input, failure, cancellation and disconnect stop the chain without synthesizing another reply. A new wake word can start again.

### Natural conversation endings

With `endDetection: "agent"` or `"both"` (the default), the same normal agent run can call `clawsat_end_conversation` when the user's complete request clearly finishes the conversation. A brief closing “Danke” or “Thanks” after an answered request is an ending in that context, while “Thanks, and what about tomorrow?” remains a question. The tool asks for a short spoken acknowledgement without inviting another question. There is no built-in mandatory closing word. By default no separate classification model is used; optional native Decision assistance is described below. The current final answer is still spoken; the tool only disables the next recording. Tool text is not part of speech synthesis.

ClawSat declares OpenClaw's native `loading: "always"` metadata for this small tool and registers its usage instructions with `promptGuidance`. The host controls tool placement, budget and policy; the factory still offers it only during the matching active conversation turn. Older hosts such as OpenClaw 2026.11.10/November extended-stable and 2026.12.6 ignore this loading hint but still support native tool guidance. Tool instructions are not manually appended to the device's voice prompt. Your configured voice prompt and location are unchanged.

Normal OpenClaw tool policy applies. The selected agent must be allowed to use `clawsat_end_conversation`; ClawSat does not override a deny rule. Setting `plugins.entries.clawsat.hooks.allowPromptModification` to `false` also suppresses the native usage guidance; ClawSat does not bypass that host policy. If the agent does not call it, the configured round limit and quiet timeout still apply. Contextual recognition depends on the selected agent and is not guaranteed by offline fixtures.

`endDetection: "phrases"` uses only `endPhrases`. `"both"` combines them with the agent decision, and `"agent"` ignores the phrase list. The optional list defaults to empty. Phrases match the **whole transcribed utterance**, ignoring case, punctuation and whitespace; they do not match substrings in longer questions. A matching phrase still goes through the normal agent so it can give a final spoken acknowledgement.

### Optional native Decision assistance

Set `conversation.useDecisionModel` to `true` on an existing conversation-enabled device to try OpenClaw's native Decision model. It defaults to `false`; merely configuring a Decision model in OpenClaw does not enable this ClawSat option.

```json
{
  "conversation": {
    "enabled": true,
    "maxFollowUps": "unlimited",
    "idleTimeoutMs": 3000,
    "endDetection": "agent",
    "useDecisionModel": true
  }
}
```

Merge the settings into that device entry rather than replacing its other configuration. Model selection and credentials stay in OpenClaw: the routed agent's `decisionModel` override or the central default is used. There is no ClawSat provider/model setting, download or extra keyword list. The native call asks two independent questions using the complete current transcript and at most four recent text contributions from the same routed session: whether the conversation is ending and whether a substantive reply or pending task still needs handling.

A clear end with no substantive reply returns the device to wake-word standby without another agent response or synthesized goodbye. A clear end that still needs a final answer runs the normal agent and speaks its reply before disabling the next recording. A continuing request runs the normal agent, which can still use its conversation-end tool. An acknowledgement with no clear closing intent is not silently discarded; it also goes to the normal agent.

Both answers must provide valid Boolean probabilities outside the uncertainty interval: at least `0.8` for true, at most `0.2` for false. These are conservative routing thresholds, not a measured accuracy guarantee. Missing answers, uncertainty, question errors, unavailable models or runtime support, provider failure and the native three-second deadline retain the existing agent/phrase behavior. Cancellation stops the turn instead of starting another agent or allowing late audio. ClawSat does not retry providers or switch models.

Context comes from OpenClaw's public `session-store-runtime` reader using the routed agent and device session, not a local transcript parser or a second message cache. Native record IDs and timestamps are not sent as evidence. If that optional reader cannot supply a context result, the normal agent handles the turn.

The extra call occurs only when conversation mode and `useDecisionModel` are both enabled. It can add latency and configured-provider cost; the selected provider receives the supplied text context. This is intent classification, not an audio/VAD replacement: a transcript cannot establish whether the microphone captured actual speech. Capture limits, end-of-speech detection and `idleTimeoutMs` are unchanged. Older supported OpenClaw versions without the optional Decision runtime keep the normal agent path.

### Firmware and verification boundary

ClawSat sets ESPHome's existing `continue_conversation` flag on each permitted reply and waits for the device's matching follow-up request. It does not start the microphone using a guessed playback duration, HTTP download completion or a second announcement. The device firmware owns the transition from playback back to listening. Issuing a TTS URL is not evidence that the final audio sample has played.

Offline tests cover round counts, decision isolation, silence and failure cleanup. Capture emits `STT_START` when recording is admitted, `STT_VAD_START` once speech qualifies under `minSpeechMs`, and `STT_VAD_END` when that recording proceeds to transcription. Silence, a shorter isolated noise or cancellation before speech do not announce a speech interval. These checks do not prove real microphone timing, model tool selection or audibility. ESPHome has upstream playback/continuation fixes ([PR #24406](https://github.com/esphome/esphome/pull/24406)); a merged upstream fix does not establish that a given stock firmware contains it. Before claiming hardware acceptance, record the actual firmware version and verify that recording starts after the reply finishes, long replies do not consume the idle budget, unanswered follow-ups return to wake-word standby, and a fresh wake works after a playback failure. No firmware update is implied by enabling this configuration.

## Local reply duration

ClawSat collects up to 8,000 characters of final reply text, including separators. It rejects a longer reply before synthesis. A concise voice prompt can help keep the audio within the speaker's duration limit.

In 0.2.0, **exactly 90 seconds** of decoded 48 kHz mono PCM16 audio is accepted. A longer local answer fails in full. The device receives an error, the turn ends as `failed` and no playback URL is published.

FFmpeg accepts at most 8 MiB of synthesized input and runs for up to 15 seconds. The converter reads a pipe using an allowlisted demuxer. It checks up to 4,320,001 resampled samples, independent of timestamp gaps. The extra sample triggers rejection. At most 8,640,000 bytes of local PCM are retained. Cancellation terminates conversion.

[Local speaker delivery](diagnostics.md#playback-on-the-voice-pe-speaker) · [HTTP 30-second limit](http-audio.md#http-audio-profile) · [MusicCast 30-second limit](musiccast.md)
