# ClawSat

ClawSat connects a voice satellite directly to OpenClaw. Say the device's
wake word to talk to your OpenClaw agent and hear the reply on the satellite.
No Home Assistant server, separate relay, or firmware change is required.

## Documentation

- [Voice PE setup](docs/voice-pe-setup.md) — connect, pair, and test your device.
- [Voice and recording options](docs/voice-and-recording.md) — customize prompts, room context, and recording sensitivity.
- [HTTP audio playback](docs/http-audio.md) — configure an external audio receiver.
- [Turn cancellation and cleanup](docs/turn-lifecycle.md) — understand teardown and provider timeout boundaries.
- [Diagnostics and validation](docs/diagnostics.md) — check gateway logs, playback, and tests.
- [Contributing](CONTRIBUTING.md) — report issues, develop, and validate changes.

## Compatible devices

Tested with the [Home Assistant Voice Preview Edition](https://www.home-assistant.io/voice-pe/)
running its stock ESPHome firmware. Other devices have not been verified.

## Requirements

- A [compatible voice satellite](#compatible-devices) on your LAN.
- OpenClaw 2026.11.10 or later, Node.js 22.20 or later, and `ffmpeg` on the gateway.
- Speech-to-text and text-to-speech configured in OpenClaw.
- A gateway LAN IPv4 address and playback port reachable directly by the Voice PE.

## Quick start

1. Configure speech-to-text and text-to-speech on your OpenClaw gateway.
2. [Install ClawSat](#installation) on the gateway.
3. On Linux or macOS, ask your owner-authorized agent to use the [agent-guided setup](docs/agent-setup.md), or run `openclaw clawsat setup` and follow the [Voice PE setup guide](docs/voice-pe-setup.md). On native Windows, use the manual environment-backed configuration below.
4. Check that the gateway has applied the configuration. Say the wake word, ask a short question, and confirm the reply is audible on the Voice PE.

## Installation

Once ClawSat is published on [ClawHub](https://clawhub.ai/reisball/plugins/clawsat), install it with:

```sh
openclaw plugins install clawhub:@reisball/clawsat
```

### Install from an archive

Use the `.tgz` from [GitHub Releases](https://github.com/reisball/clawsat/releases), or build it from source with `npm ci && npm pack`. Install the archive by path:

```sh
openclaw plugins install ./reisball-clawsat-0.1.1.tgz
```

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
See [playback on the Voice PE speaker](docs/diagnostics.md#playback-on-the-voice-pe-speaker)
for details on the LAN address and port in this example.

## License

[Apache License 2.0](LICENSE). The bundled ESPHome client retains its ISC license.
