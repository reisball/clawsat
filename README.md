<h1 align="center">ClawSat for OpenClaw</h1>

<p align="center">
  Say the wake word on a Voice PE, ask your OpenClaw agent a question and hear the reply in the room.<br>
  One Gateway can serve up to four satellites running stock ESPHome firmware.
</p>

<div align="center">

[![Apache License 2.0](https://img.shields.io/badge/license-Apache%202.0-0969da)](LICENSE)
[![GitHub Releases](https://img.shields.io/badge/GitHub-Releases-4641d9)](https://github.com/reisball/clawsat/releases)

<blockquote>
  <p align="center">ClawSat connects directly to the ESPHome Native API. No Home Assistant server, separate relay or firmware change is required.</p>
</blockquote>

[Installation](#installation) · [Quick start](#quick-start) · [Documentation](docs/README.md) · [Releases](https://github.com/reisball/clawsat/releases)

</div>

<a name="features"></a>

## ✨ Features

🎙️ **Voice conversations** — Use OpenClaw's speech recognition, agents and speech synthesis. Enable one hands-free follow-up on the Voice PE speaker.<br>
🏠 **Rooms and routing** — Give each device its own session, agent binding, room context and recording settings.<br>
🔊 **Playback** — Choose a speaker per satellite. Use its built-in speaker, an [HTTP audio receiver](docs/http-audio.md) or [Yamaha MusicCast](docs/musiccast.md) in the development build.<br>
🔑 **Pairing** — Set up a device from the terminal or use an existing Noise key. The development build also supports [agent-guided setup](docs/agent-setup.md).<br>
🔎 **Diagnostics** — [Trace a missing reply](docs/diagnostics.md#trace-a-missing-reply) using connection and turn events without logging transcripts or keys.

<a name="compatible-devices"></a>
<a name="requirements"></a>

## 📋 Requirements

- A [Home Assistant Voice Preview Edition](https://www.home-assistant.io/voice-pe/) on a trusted LAN. This is the verified device. Other satellites are untested.
- An OpenClaw Gateway with plugin API 2026.11.10 or later, a configured agent, speech-to-text, text-to-speech and `ffmpeg` on its PATH.
- A Node.js version supported by your Gateway. OpenClaw 2026.11.10 and 2026.12.3 require Node 24.16+ within the 24.x line or 26.1+. [Check your version](docs/setup.md#1-prepare-the-gateway).
- For Voice PE or MusicCast playback, a Gateway LAN IPv4 address and free port reachable directly by the selected speaker. The [HTTP-only option](docs/http-audio.md#clawsat-configuration) in the development build needs no local listener.

<a name="installation"></a>

## 📦 Installation

Install the published plugin from [ClawHub](https://clawhub.ai/reisball/plugins/clawsat) on the Gateway.

```sh
openclaw plugins install clawhub:@reisball/clawsat
```

If OpenClaw asks for capability consent, [review the requested capabilities](https://docs.openclaw.ai/cli/plugins). Repeat the command with `--accept-capabilities` only if you agree.

### Install from an archive

Alternatively, download [the v0.1.1 archive](https://github.com/reisball/clawsat/releases/download/v0.1.1/reisball-clawsat-0.1.1.tgz) and run this command in the download directory on the Gateway.

```sh
openclaw plugins install ./reisball-clawsat-0.1.1.tgz
```

**Using v0.1.1?** Follow the [v0.1.1 setup guide](https://github.com/reisball/clawsat/blob/v0.1.1/docs/voice-pe-setup.md). Agent-guided setup, `--retry-provisioning`, MusicCast and HTTP-only operation without a local listener require the [0.2.0 development build](#build-from-source). [Compare the two versions](docs/migration.md).

<a name="quick-start"></a>

## 🚀 Quick start

1. [Connect the Voice PE to Wi-Fi](docs/voice-pe-setup.md#1-join-the-lan) and identify it in your router. Leave a working device paired.
2. On Linux or macOS, run `openclaw clawsat setup` as the Gateway user. Review the [pairing modes](docs/voice-pe-setup.md#3-choose-the-pairing-mode) before confirming. On native Windows or with an existing key, use [manual configuration](docs/setup.md#use-an-existing-noise-key).
3. [Bind the device to an agent](docs/setup.md#3-select-an-agent), run `openclaw config validate` and check that the Gateway applied the configuration. Release any other Assist client. Say the wake word and ask a short question. Confirm you hear the answer on the intended speaker.

<a name="configuration"></a>
<a name="documentation"></a>

## 📚 Documentation

[Documentation index](docs/README.md) · [First device](docs/setup.md) · [Configuration](docs/configuration.md) · [Upgrading](docs/migration.md)

Already have the device's Noise key? Use the [manual configuration example](docs/setup.md#use-an-existing-noise-key) and [agent binding](docs/setup.md#3-select-an-agent).

For an installed plugin, use the guides in its `docs/` directory. The [guides on main](https://github.com/reisball/clawsat/tree/main/docs) describe the development build.

Explore [voice and recording](docs/voice-and-recording.md), [turn cancellation](docs/turn-lifecycle.md) and [diagnostics](docs/diagnostics.md).

<a name="build-from-source"></a>

## 🛠️ Build from source

From a checkout with Node.js, npm and FFmpeg, run the following on Linux or macOS.

```sh
npm ci
npm test
npm pack
```

Install the locally built archive on the Gateway. Version 0.2.0 is unreleased.

```sh
openclaw plugins install ./reisball-clawsat-0.2.0.tgz
```

Continue with [your first device](docs/setup.md). See the [developer guide](https://github.com/reisball/clawsat/blob/main/CONTRIBUTING.md) for SDK tests and platform limits.

<a name="contributing"></a>

## 🤝 Contributing

See [Contributing](https://github.com/reisball/clawsat/blob/main/CONTRIBUTING.md), [open issues](https://github.com/reisball/clawsat/issues) and the [changelog](https://github.com/reisball/clawsat/blob/main/CHANGELOG.md).

<a name="license"></a>

## ⚖️ License

[Apache License 2.0](LICENSE). The bundled ESPHome client retains its ISC license.
