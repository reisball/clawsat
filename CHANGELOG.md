# Changelog

## Unreleased

Planned source tag: `v0.3.0-dev.0`. This development version is not a published release.

### Added

- Optional per-device native Decision assistance for conversation control (#64), disabled by default. Use the routed agent's centrally selected model for contextual end/reply judgments; retain the normal agent on uncertainty, unavailable SDK/model support or errors. Clear closures may avoid another generated reply; pending final answers remain speakable. No provider configuration or audio classifier is added to the plugin.
- Optional per-device turn-based conversation mode (#60): configurable additional listening rounds (including unlimited), quiet timeout and contextual conversation endings from the normal agent, plus optional exact closing phrases. Existing wake-word and single-follow-up behavior remains unchanged by default. No realtime model or firmware modification is required by the implementation; firmware playback timing and audibility still need hardware acceptance.

### Fixed

- Default the optional conversation follow-up quiet window to three seconds (#66). Preserve explicit per-device timeouts, supported ranges, speech-end detection and Decision behavior.
- Integrate the scoped conversation-end tool with native always-loaded metadata and `promptGuidance` (#62). Clarify closing thanks versus a new request, preserve device prompt/location, and retain normal tool policy and a short final spoken acknowledgement.
- Send native capture phases in order: `STT_START` on admission, then `STT_VAD_START` only once speech qualifies (#62). Silence and cancellation before speech no longer announce a detected command.
- Correct the test-only agent-outcome contract classification for OpenClaw's November extended-stable patch line (#58). The daily check no longer treats 2026.11.34 as a modern outcome reader merely because its exact version was absent from a list. Add patch and release-boundary regressions; retain strict real-SDK assertions, zero-skip CI gates and unchanged runtime behavior.

## 0.2.2 — 2026-12-20

A public-SDK compatibility and automated-verification update. This release builds on the 0.2 series' agent-guided satellite setup, per-device Yamaha MusicCast playback and HTTP-only output.

### Changed

- Use OpenClaw's public agent-outcome callback and settled-outcome reader instead of directly reading a private dispatch-result symbol (#51).
- Suppress speech after a reported failure or abort, including after final reply text has already been collected. Detect settled recovery failures even when the host previously reported completion; keep successful callback-less command replies working.
- Record OpenClaw 2026.12.16 as the package build/verification version; keep the declared minimum plugin API at 2026.11.10.
- Use rendered GitHub file links in the packaged README so documentation opens correctly from ClawHub.

### Added

- GitHub Actions checks for pull requests and `main`: source syntax, packaged documentation and examples, audio conversion, complete SDK-backed tests and native installation of the locally built archive (#53).
- Minimum and pinned-stable SDK lanes, an additional Node 26 lane on `main`, and daily/manual compatibility checks against npm `latest`, `extended-stable` and `beta`. Jobs record the exact resolved versions and fail on skipped SDK tests.
- Weekly Dependabot update proposals for npm dependencies and GitHub Actions.

### Upgrading

Update without re-pairing working satellites or changing device IDs, credential references, agent bindings or output settings. See the [upgrade guide](docs/migration.md). No new firmware is required. Existing MusicCast playback restrictions are unchanged; this release does not add interruption/resume for arbitrary sources or grouped speakers.

### Validation

The full offline suite passes 409 tests without skips on OpenClaw 2026.11.10, 2026.11.33, 2026.12.16 and 2026.12.18-beta.2. CI verifies native installed-plugin discovery, the setup command and tool registration; pinned stable also passes on Node 26. The candidate was additionally checked in isolation on a beta host, including existing device-configuration validation, a synthetic spoken-audio STT/TTS roundtrip and WAV conversion. These checks do not prove live agent responses, pairing or audible playback after upgrade. No new native Windows or hardware hearing test is claimed. See [SDK compatibility evidence](https://github.com/reisball/clawsat/blob/main/CONTRIBUTING.md#agent-outcome-sdk-compatibility).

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
