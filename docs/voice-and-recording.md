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
