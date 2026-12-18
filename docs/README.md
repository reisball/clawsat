# ClawSat for OpenClaw documentation

Start with [one Voice PE and one agent](setup.md). If you already have a working satellite, [check your installed version](migration.md) before following recovery instructions.

## Connection and setup

- [First device](setup.md) — Prepare the Gateway, use an existing key, bind an agent and check the first reply.
- [Voice PE setup](voice-pe-setup.md) — Join Wi-Fi, pair from a terminal and [recover after an interruption](voice-pe-setup.md#if-interrupted-or-unverified).
- [Agent-guided setup](agent-setup.md) — Inspect a device and review a one-time approval from an owner conversation.
- [Configuration reference](configuration.md) — Look up device fields, credential sources, defaults and session routing.

## Conversations and audio

- [Voice and recording](voice-and-recording.md) — Adjust room context, sensitivity, timing and hands-free follow-ups.
- [Voice PE speaker](diagnostics.md#playback-on-the-voice-pe-speaker) — Check the direct LAN path, playback URLs and download limits.
- [HTTP audio](http-audio.md) — Send a reply to an external receiver and interpret its job status.
- [Yamaha MusicCast](musiccast.md) — Play replies on an idle LAN speaker and restore its settings after each turn.

## Operations and development

- [Diagnostics](diagnostics.md) — Trace a missing reply, identify connection failures and verify playback.
- [Turn lifecycle](turn-lifecycle.md) — Follow the audio pipeline, timeouts, cancellation and reconnection.
- [Upgrading](migration.md) — Compare the release with the development build and preserve existing credentials.

[Project home](../README.md) · [Configuration reference](configuration.md) · [Contributing](https://github.com/reisball/clawsat/blob/main/CONTRIBUTING.md)
