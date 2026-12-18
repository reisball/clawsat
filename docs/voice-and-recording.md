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

## Local reply duration

ClawSat collects up to 8,000 characters of final reply text, including separators. It rejects a longer reply before synthesis. A concise voice prompt can help keep the audio within the speaker's duration limit.

On the development build, **exactly 90 seconds** of decoded 48 kHz mono PCM16 audio is accepted. A longer local answer fails in full. The device receives an error, the turn ends as `failed` and no playback URL is published.

FFmpeg accepts at most 8 MiB of synthesized input and runs for up to 15 seconds. The converter reads a pipe using an allowlisted demuxer. It checks up to 4,320,001 resampled samples, independent of timestamp gaps. The extra sample triggers rejection. At most 8,640,000 bytes of local PCM are retained. Cancellation terminates conversion.

[Local speaker delivery](diagnostics.md#playback-on-the-voice-pe-speaker) · [HTTP 30-second limit](http-audio.md#http-audio-profile) · [MusicCast 30-second limit](musiccast.md)
