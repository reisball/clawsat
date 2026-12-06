# ClawSat

ClawSat connects the [Home Assistant Voice Preview Edition](https://www.home-assistant.io/voice-pe/)
directly to OpenClaw. Say the device's wake word to talk to your OpenClaw
agent and hear the reply on the device's speaker. No Home Assistant server,
separate relay, or firmware change is required.

## Requirements

- Home Assistant Voice Preview Edition on your LAN, with its stock ESPHome firmware.
- OpenClaw 2026.11.10 or later, Node.js 22.20 or later, and `ffmpeg` on the gateway.
- Speech-to-text and text-to-speech configured in OpenClaw.
- A gateway LAN IPv4 address and playback port reachable directly by the Voice PE.

## Quick start

1. Configure speech-to-text and text-to-speech on your OpenClaw gateway.
2. Install the built ClawSat archive on the gateway: `openclaw plugins install ./reisball-clawsat-0.1.0.tgz`. To build the archive from source, run `npm ci && npm pack` in the repository.
3. On Linux or macOS, run `openclaw clawsat setup` and follow the [Voice PE setup guide](docs/voice-pe-setup.md). On native Windows, use the manual environment-backed configuration below.
4. Check that the gateway has applied the configuration. Say the wake word, ask a short question, and confirm the reply is audible on the Voice PE.

## Configuration

Use this manual example if you already have the device's ESPHome Noise key.
Provide the key through a protected gateway environment variable; do not
put it in configuration, commands, or logs.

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

### Local speaker playback

Set `playbackHost` to an explicit LAN IPv4 address and `playbackPort` to a
port the Voice PE can reach. The device fetches its reply over unencrypted
HTTP. Keep the listener on a trusted LAN, restrict it to the device network,
and do not forward it through a proxy or NAT. Playback URLs are random,
short-lived, and checked against the configured device address.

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

## Diagnostics

See [Diagnostics and validation](docs/diagnostics.md) for gateway logs,
automated tests, and hardware checks.

## License

[Apache License 2.0](LICENSE). The bundled ESPHome client retains its ISC license.
