# Contributing to ClawSat

ClawSat is a JavaScript ES-module channel plugin for OpenClaw. It uses the ESPHome Native API on stock firmware. The verified device is the Home Assistant Voice Preview Edition. Start with the [README](README.md), [documentation index](docs/README.md) and [turn lifecycle](docs/turn-lifecycle.md).

## Issues

Check for duplicates and keep each report focused. Use the [issue templates](https://github.com/reisball/clawsat/issues/new/choose). Discuss substantial changes before implementation.

| Type | Include |
| --- | --- |
| Reproduced defect | Expected and observed behavior, impact, minimal steps, versions, sanitized evidence and acceptance criteria |
| Investigation | Observations, frequency, what remains unverified and a way to narrow down the cause |
| Feature | Use case, proposed behavior, alternatives, acceptance criteria and an offline or hardware validation plan |
| Documentation | Page, affected version, what a reader would do and the corrected steps |

Include ClawSat commit or version, OpenClaw, Node.js, OS, output mode and relevant device and firmware versions. Check upstream documentation before proposing a workaround. A failed test or a missing reply alone cannot identify the failing component.

## Local development

Use npm, FFmpeg and Node.js. The standalone plugin declares Node.js 22.20 or newer. When testing with OpenClaw, use a runtime supported by that host too. For OpenClaw 2026.11.10 and 2026.12.3, use Node 24.16+ within 24.x or 26.1+. [Check a different version](docs/setup.md#1-prepare-the-gateway).

Run the same npm commands on Linux and native Windows. Make sure Node.js, npm and FFmpeg are all on PATH. Use a Linux filesystem for a WSL checkout so the permission checks see POSIX modes.

```sh
npm ci
npm test
npm pack --dry-run
```

`npm ci` installs the locked dependency and runs `prepare`. Both `pretest` and `prepack` regenerate the private onboarding SDK under `dist/onboarding-sdk/`. To rebuild it explicitly, use `npm run prepare`. No separate compile, lint or type-check script is defined.

The [preparation script](scripts/prepare-onboarding-sdk.mjs) checks the pinned `esphome-client` version and expected source before applying onboarding corrections. Change the script and regression tests together. Never edit generated output or the installed dependency. The running Native API client uses the regular dependency. Review both paths when updating it.

Use `npm pack` to build a local installable archive. Inspect the contents before installing it on a test Gateway. Packaging a private project does not publish it. Do not commit generated archives, `dist/` or `node_modules/`.

## Tests and compatibility

Use OpenClaw's supported plugin SDK interfaces for routing, STT, dispatch and TTS. The [package](package.json) declares plugin API 2026.11.10 or later and records 2026.12.13 as the build version. Record the exact versions you test and any gaps.

`npm test` runs Node's test runner. Add focused regression cases for the affected failure, cancellation, reconnect, routing or credential paths. Include the following optional checks when an appropriate local OpenClaw package is available.

| Environment variable | Coverage |
| --- | --- |
| `OPENCLAW_TEST_SDK_ROOT` | Path to an OpenClaw package directory. The account-start test uses its public registration and routing with device and playback doubles. It also runs if the package resolves normally. |
| `CLAWSAT_OPENCLAW_ARTIFACTS` | JSON array of absolute paths to OpenClaw package directories. The agent test inspects version-specific bundled registrar, approval and rendering code and exercises the real public outcome reader through the voice adapter. The bundled-code fixture has been checked against the 2026.12.13 and 2026.12.16 layouts. |

For a local 2026.12.13 package, replace both paths in this POSIX shell example.

```sh
OPENCLAW_TEST_SDK_ROOT=/path/to/node_modules/openclaw \
CLAWSAT_OPENCLAW_ARTIFACTS='["/path/to/node_modules/openclaw"]' \
npm test
```

Without the corresponding package or artifact list, these tests can skip. A change to a bundled source layout may require updating the artifact fixture. Isolated registration does not exercise a live approval.

On native Windows, use PowerShell with a local 2026.12.13 package. Replace the example path.

```powershell
$env:OPENCLAW_TEST_SDK_ROOT = 'C:\path\to\node_modules\openclaw'
$env:CLAWSAT_OPENCLAW_ARTIFACTS = ConvertTo-Json -InputObject @($env:OPENCLAW_TEST_SDK_ROOT) -Compress
npm.cmd test
```

### Agent-outcome SDK compatibility

ClawSat uses the public `GetReplyOptions.onAgentRunTerminalOutcome` callback and the public `readAgentRunTerminalOutcome` export from `openclaw/plugin-sdk/channel-inbound`. It never reads the private symbol directly. Any callback value other than `completed` suppresses synthesis for that turn; later notifications cannot erase a non-success outcome. This includes the `aborted` value emitted by both checked 2026.12.x packages. Dispatch rejection, delivery errors and the caller's abort signal remain independent checks.

| OpenClaw | Evidence for this change |
| --- | --- |
| [2026.11.10 SDK export](https://github.com/openclaw/openclaw/blob/v2026.11.10/src/plugin-sdk/channel-inbound.ts#L56-L59) | Official versioned source declares the callback and exports the settled-outcome reader. Release-package execution for this change is unverified. |
| 2026.12.13 | Existing local SDK package: offline account registration/routing and agent-tool registrar/approval fixtures; installed dispatch/runner code forwards the callback and can report `aborted`. |
| 2026.12.16 | Existing local SDK package: the same offline checks; installed dispatch/runner code forwards the callback and can report `aborted`. |
| [2026.12.18-beta.2 SDK export](https://github.com/openclaw/openclaw/blob/v2026.12.18-beta.2/src/plugin-sdk/channel-inbound.ts#L65-L68) | Official versioned source forwards the callback, including `aborted`, and exports the settled-outcome reader. Release-package execution is unverified. |

The declared minimum stays 2026.11.10. A compatibility range is not evidence that every intermediate or future release was tested. The version-independent adapter regressions use controlled callbacks; the SDK fixtures do not run a real model or prove a complete live voice turn. No new hardware, audibility or native Windows run is implied by these checks.

The callback alone is not a complete dispatch-outcome contract: host-side recovery can mark the settled dispatch failed without another callback, even after reporting completion. After dispatch settles, ClawSat also reads `result.dispatchResult` through the public SDK accessor. A recorded failure or abort prevents synthesis. Successful command replies without an agent callback or recorded agent outcome remain accepted. Local package fixtures exercise the actual exported reader with synthetic host annotations and the ClawSat adapter; they do not execute the host's full recovery pipeline.

### Platform coverage

| Environment | Checks with both SDK fixtures enabled |
| --- | --- |
| Ubuntu 24.04 under WSL, Node 24.16.0, FFmpeg 7.0.2 | Full suite including managed credentials and file permissions |
| Native Windows, Node 24.22.3, FFmpeg 8.1.1 | Environment credentials, guided setup rejection, adapter assertions and playback. Three POSIX checks skip and managed-key sibling combinations run only on POSIX. |

Interactive CLI tests simulate Linux with mocked storage on either host. Real filesystem tests use the host's own permission model. The slow-download fixture holds writes above the response high-water mark to ensure a pending transfer even when loopback can buffer the complete WAV. A separate full-size GET exercises normal delivery.

Offline tests use synthetic audio, local HTTP and SDK doubles. Keep live dispatch, firmware compatibility and audibility separate. For authorized hardware tests, record versions, output mode, whether the first reply and follow-up were heard, failure behavior and reconnect results. [Use the validation checklist](docs/diagnostics.md#automated-tests-and-hardware-checks). Never reset, re-pair, deploy to or modify someone else's device without agreement.

### Add an output provider

1. Implement a settings validator and a synchronous factory. The factory resolves credentials once at startup and returns an object with `async play(speech, signal, playback)`. Use [the shared contract](src/output-contract.mjs) for credential errors and delivery results.
2. Register its ID, device settings key, `needsPlayback` flag, validator and factory in [the provider registry](src/outputs.mjs). Enable the listener only for providers that publish clips. Leave the Assist event sequence and agent routing unchanged.
3. Extend the [channel schema](openclaw.plugin.json) with the ID, settings and conditional requirements. Require playback settings for providers that need the listener. Reject settings for inactive providers.
4. Bound conversion and delivery, propagate cancellation, and release resources on every exit. Return `outputResult("completed")`, `outputResult("failed", code)` or `outputResult("outcome_unknown", code)` with a fixed, non-sensitive code. Never retry an uncertain delivery or fall back to another speaker.
5. Test invalid and mixed configurations, delivery, cancellation, timeout, cleanup and logging with offline fixtures. Add a configuration example and document which devices you tested.

### Documentation checks

- Add each guide to [the index](docs/README.md) and the `files` list in [package.json](package.json). Preserve existing heading links and CLI recovery bookmarks.
- Run `npm test` and `npm pack --dry-run`. The package test checks linked local guides and JSON syntax. Check anchors and examples against [the manifest](openclaw.plugin.json) and runtime validation.
- Keep installed guides self-contained. Link repository-only pages through GitHub. Put development changes under [Unreleased](CHANGELOG.md#unreleased) and keep release-specific instructions accessible.

### Version and archive checks

Use a distinct version on the development branch after a release. Keep `package.json`, both root version fields in `package-lock.json`, the source installation example and the changelog in sync. Before publishing, move the pending notes to a dated section and check that the planned Git tag is `v` followed by the package version. Run `npm pack --dry-run` and inspect the archive built from the intended commit. Keep the published installation instructions tied to the available release until the new archive is available.

## Branches, commits, and pull requests

Use an issue-linked branch such as `docs/issue-15-contribution-guidance` and focused commits referencing the issue, for example `Refs #15`. Keep unrelated cleanup separate. Use the [pull request template](.github/pull_request_template.md), real Markdown headings and actual line breaks.

Explain the change and rationale, link the issue, update affected guides, list exact commands and results, and disclose unverified behavior. Mark non-applicable checks explicitly. Separate offline results from any live Gateway or hardware checks.

## Sensitive data

Keep Noise keys, tokens, passwords, credential files, protected environment values, recordings and real transcripts out of Git, logs, tests, issues and pull requests. Use synthetic text and audio, example addresses such as `192.0.2.20` and fictitious device identifiers.

Remove device addresses, MACs, hostnames, rooms, playback URLs and identifying data from shared evidence. Preserve enough detail for reproduction. If a secret is exposed, revoke or rotate it and notify the maintainer privately. Editing the latest message or commit alone cannot remove all copies.
