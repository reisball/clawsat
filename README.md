# ClawSat

Experimental external OpenClaw channel for direct ESPHome Voice PE integration.
The satellite keeps its wake word and uses its own speaker by default. OpenClaw owns transcription,
agent routing, conversation state and synthesis. No separate relay or firmware
change is needed. ClawSat is experimental; direct speaker playback has been
tested on stock Voice PE hardware.

## Requirements

- OpenClaw 2026.11.10 or later, Node 22.20 or later, and ffmpeg on the gateway.
- A Voice PE running firmware with ESPHome Native API audio and Noise encryption
  enabled. Guided setup stores the key in the gateway profile's protected
  credentials directory. For manual setup with an existing key, use a protected
  gateway environment variable. Never put PSKs into config, commands, or logs.
  Only one Native API client can own the device's
  Assist subscription; release the previous Assist owner before testing.
- Use an explicit gateway LAN IPv4 address and a port reachable from the assigned
  device. HTTP audio is unencrypted: keep this endpoint on a trusted LAN and
  restrict it to the device network. URLs are random, short-lived, and checked
  against the configured device's IPv4 address. Do not forward the listener
  through a proxy or NAT.

## Quick start

1. Configure speech-to-text and text-to-speech on your OpenClaw gateway.
2. Install the built ClawSat archive on the gateway: `openclaw plugins install ./reisball-clawsat-0.1.0.tgz`. To build the archive from source, run `npm ci && npm pack` in the repository.
3. On Linux or macOS, run `openclaw clawsat setup` and follow the [Voice PE setup guide](docs/voice-pe-setup.md). On native Windows, use the manual environment-backed configuration below.
4. Check that the gateway has applied the configuration. Say the wake word, ask a short question, and confirm the reply is audible on the Voice PE.

## Configuration

Use this manual example if you already have the device's ESPHome Noise key:

```json
{
  "plugins": { "entries": { "clawsat": { "enabled": true } } },
  "channels": {
    "clawsat": {
      "enabled": true,
      "playbackHost": "192.0.2.10",
      "playbackPort": 8744,
      "devices": [
        {
          "id": "lab-voice",
          "host": "192.0.2.20",
          "serverName": "lab-voice",
          "pskEnv": "LAB_VOICE_NOISE_PSK",
          "followUp": true
        }
      ]
    }
  }
}
```

Use an OpenClaw peer binding with channel `clawsat`, account `default` and
direct peer ID `lab-voice` to select an agent. Device sessions must not be
collapsed or aliased by the session configuration. The host never uses device
input to choose the account, agent, or session. Voice transcripts cannot invoke
OpenClaw chat commands. The device's `followUp` option allows one hands-free
follow-up per wake, in the same OpenClaw session.

ClawSat subscribes only on an encrypted Native API connection and reconnects
with a fresh client. It bounds PCM capture by size, silence and time, and converts
supported TTS output to mono 48 kHz PCM16 WAV. Stock firmware fetches the URL supplied
by its native `TTS_END` event. Sending a URL does not establish audibility; this local path is not retried automatically.

## Diagnostics and validation

`npm ci && npm test` exercises provider boundaries, device wake/follow-up,
failure, cancellation, and actual local HTTP fetch of synthesized fixture audio.
The fixture uses SDK doubles; verify actual dispatch on an isolated host. For
hardware acceptance confirm the first reply and follow-up are audible, a failed
turn returns the device to idle, and a disconnect/reconnect does not replay audio.

The gateway logger receives one JSON event per invocation at info or warn;
filter by `service: clawsat` and correlate `turnId` across events.
No transcripts, reply text, URLs, device addresses, or secrets are logged.
For example:

```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","service":"clawsat","event":"turn.ended","message":"turn ended","deviceId":"lab-voice","turnId":"b40532c7-c520-42b6-813d-95829750ea91","outcome":"sent"}
```

### Voice and recording options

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

### Optional external HTTP speech output

The default is `"output": "voice_pe"`. To use an external receiver, add these
fields to the existing device entry:

```json
{
  "output": "http",
  "externalAudio": {
    "url": "https://receiver.example/v1/audio-playback",
    "tokenEnv": "CLAWSAT_AUDIO_TOKEN"
  }
}
```

See the [HTTP audio profile](docs/http-audio.md) for the wire contract and
the Regisseur example. No device recording or OpenClaw routing settings change.

## License

[Apache License 2.0](LICENSE). The bundled ESPHome client retains its ISC license.
