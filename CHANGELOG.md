# Changelog

## Unreleased

Development version: 0.2.2. Planned tag: `v0.2.2`. Not published.

### Added

- GitHub CI for pull requests and `main`, SDK compatibility against the minimum and pinned stable hosts, daily tracking of current npm tags, local archive installation smoke checks and weekly dependency-update PRs (#53).

### Changed

- Use the public OpenClaw agent-outcome callback and settled-outcome reader; remove the direct private dispatch-result symbol dependency (#51).
- Suppress speech when the public callback reports a failed or aborted run, including when final text was already collected. Both checked 2026.12.x packages report aborted outcomes.
- Read settled recovery failures through the public SDK accessor, including failures recorded after a completion callback. Preserve callback-less command replies.

## 0.2.1 — 2026-12-19

Fix the resource-use issue reported by the ClawHub 0.2.0 audit: cancelled voice turns no longer admit more provider work while an earlier operation is still pending.

### Fixed

- Keep a satellite's processing slot occupied until cancelled or timed-out provider work actually settles. Refuse new starts while busy instead of accumulating more TTS operations; other satellites remain independent (#47).
- Use the existing Native API error response for busy requests. Do not capture, queue or replay them. Normal admission resumes after settlement; late cancelled audio remains suppressed.
- Clarify busy-after-cancellation diagnostics and the effect of a provider that never settles.

### Upgrading

Update the plugin without re-pairing working satellites or changing credentials and agent bindings. If a provider is still finishing a cancelled request, wait for it to settle before asking again on that device. See [turn cancellation and cleanup](docs/turn-lifecycle.md).

### Validation

387 offline tests passed with no skips, including local OpenClaw 2026.12.13 SDK checks. Independent review approved the exact fix; regressions cover cancellation, timeout, late success/failure, busy-response errors, sibling independence, follow-up and reconnect behavior. No new live gateway, firmware or speaker-hearing test was performed for this release.

## 0.2.0 — 2026-12-19

Agent-guided satellite setup, per-device Yamaha MusicCast playback and reliability improvements. The release archive is `reisball-clawsat-0.2.0.tgz` and its source tag is `v0.2.0`.

### Added

- Select [Yamaha MusicCast](docs/musiccast.md) per satellite alongside Voice PE and HTTP playback. A shared provider registry handles selection, validation and listener requirements (#42).
- Run HTTP-only accounts without a local playback address, port or listener. Mixed accounts open the shared server only for usable local speakers (#33).
- Inspect a Wi-Fi-connected Voice PE from an owner conversation and review a one-time native approval with [agent-guided setup](docs/agent-setup.md) (#3).
- Recover an explicitly rejected first key with [`--retry-provisioning`](docs/voice-pe-setup.md#explicitly-rejected-first-key) after fresh identity and provisioning checks. The existing key is reused (#8).
- Find setup, device settings, recovery and release differences in the [documentation index](docs/README.md) and [configuration reference](docs/configuration.md) (#29, #30, #31).

### Changed

- Check voice capture end events and exercise slow downloads and CLI behavior on both Windows and Linux (#34, #35).
- Distinguish a requested Assist subscription from actual voice activity and report bounded, sanitized [connection reasons](docs/diagnostics.md#safe-connection-failure-reasons) (#10, #14).
- Explain credential permissions, confirmed or uncertain setup progress and cancellation in the terminal (#11).
- Document contribution and validation requirements and provide ClawSat issue and pull request templates (#15).

### Fixed

- Reject HTTP replies over 30 seconds before sending any audio, even when timestamps have gaps (#32).
- Continue retrying refused devices and increase the delay for short-lived connections without interrupting other satellites (#5, #9).
- Skip only devices with unavailable environment credentials when a usable sibling remains (#6).
- Wait for unfinished voice work on disconnect and shutdown while preventing late playback (#7).
- Keep admitted local downloads alive across URL expiry and handle single byte ranges consistently (#4, #13).
- Reject local replies over 90 seconds using decoded sample counts, including inputs with timestamp gaps (#12).

### Upgrading

Keep existing device IDs, credential references, agent bindings and recording settings. Working satellites do not need to be paired again. Follow the [upgrade guide](docs/migration.md) and check the first spoken reply on each configured speaker after updating.

### Validation

The release passed 382 offline tests with no skips, including local OpenClaw 2026.12.13 SDK checks. Package validation does not replace live gateway, pairing or audibility checks; this release preparation did not repeat those tests. The new agent setup path has source-contract verification for the minimum declared OpenClaw 2026.11.10, but has not been executed against that full release package.

## 0.1.1 — 2026-12-11

- Declare the Voice category for ClawHub discovery. Runtime behavior is unchanged.

## 0.1.0 — 2026-12-11

- Connect a Home Assistant Voice Preview Edition directly to OpenClaw over your LAN without a Home Assistant server or a separate relay.
- Pair a device with `openclaw clawsat setup` and configure its room, voice prompt and recording options independently.
- Hear spoken replies on the satellite with one optional hands-free follow-up per wake, or send speech audio to an HTTP playback receiver.
