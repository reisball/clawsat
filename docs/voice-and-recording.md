# Voice and recording options

Set `voicePrompt`, `captureMs` (1000–30000) and `endSilenceMs` (200–5000)
in `channels.clawsat.defaults` or on an individual device. Device options
override channel defaults. The prompt is optional and is passed only to the
voice turn, separately from the transcript. An empty device prompt disables
an inherited prompt. Timing still defaults to 12000 ms maximum capture and
700 ms of quiet after speech. The same defaults/override mechanism supports:

| Option | Range | Default | Meaning |
| --- | --- | --- | --- |
| `minSpeechMs` | 20–1000 ms | 100 | Minimum accumulated voiced audio before accepting a turn. Lower values can retain brief phrases; higher values reject short noises. |
| `rmsThreshold` | 1–32767 | 350 | Minimum per-frame RMS in signed PCM16 amplitude units (not dB) to count as speech. Raise in a noisy room; lower for quieter speech. |

The plugin uses an RMS detector. Tune the quiet duration with `endSilenceMs`.
Wake words are not changed.

Example voice prompt: “Reply in natural spoken language without Markdown.
Write numbers and abbreviations so they are easy to understand aloud.”

Set optional `location` on each device (e.g. `"Küche"`). The agent
receives the configured room as voice-turn context, separate from the
transcript. It does not bind a TV or grant device permissions.

## Local reply duration

Local Voice PE replies accept at most **90 seconds** of decoded audio (mono,
48 kHz, signed PCM16). Exactly 90 seconds is accepted. Longer synthesized replies
are rejected in full: the turn reports `failed` and the device receives an error,
not a shortened reply or a successful `sent` result. No playback URL is published
for that reply. Keep requested spoken replies concise to stay within this limit.

Encoding remains bounded: input is limited to 8 MiB, retained decoded PCM to
8,640,000 bytes, and FFmpeg execution to 15 seconds. FFmpeg reads only from the
input pipe using an allowlisted demuxer and the `pipe` protocol. Local conversion
is bounded to 4,320,001 resampled output samples (90 seconds plus one sample),
not input timestamps, so timestamp gaps cannot hide excess decoded audio. The
extra sample triggers rejection and process termination rather than being
retained or played. Cancellation also terminates encoding. The separate external
HTTP audio route retains its
[30-second limit](http-audio.md).
