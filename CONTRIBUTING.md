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

Use OpenClaw's supported plugin SDK interfaces for routing, STT, dispatch and TTS. The [package](package.json) declares plugin API 2026.11.10 or later and records 2026.12.16 as the build version. Record the exact versions you test and any gaps.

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

### GitHub CI and ongoing SDK checks

ClawSat follows the [Fluxer plugin CI structure](https://github.com/reisball/fluxer-for-openclaw/tree/main/.github/workflows), with JavaScript and audio checks instead of a TypeScript build.

| Trigger | Checks |
| --- | --- |
| Pull request | Source syntax; packed documentation, JSON examples and version metadata; full tests and native installed-package discovery with OpenClaw 2026.11.10 and pinned stable 2026.12.16 on Node 24 |
| Push to `main` | All PR checks, plus pinned stable on Node 26 |
| Daily at 04:23 UTC or manual dispatch | Full tests and installed-package discovery against the resolved npm tags `latest`, `extended-stable` and `beta` |

See [Verify](.github/workflows/verify.yml), the reusable [SDK workflow](.github/workflows/sdk.yml) and [Daily OpenClaw compatibility](.github/workflows/sdk-daily.yml). Every SDK lane installs FFmpeg, supplies both SDK test variables, requires passing tests with zero skips and records the actual SDK and Node versions in its job summary. An unavailable npm tag or unrecognized host fixture fails the lane; it is not silently treated as a successful compatibility check.

SDK packages are installed outside the checkout with lifecycle scripts disabled. The installer smoke builds ClawSat from the current source, not a published ClawSat release. It uses a disposable state/profile and never starts a Gateway or contacts a satellite or model. Runtime dependency installation may use the npm registry. A green run verifies the checked paths, not live pairing, approvals, firmware or audible playback.

To reproduce a matrix lane, use its exact recorded OpenClaw version and a Node version supported by that host. Install FFmpeg, run `npm ci`, then install the SDK outside the checkout:

```sh
sdk_dir=$(mktemp -d)
npm install --prefix "$sdk_dir" --ignore-scripts --no-save --no-package-lock "openclaw@2026.12.16"
export OPENCLAW_TEST_SDK_ROOT="$sdk_dir/node_modules/openclaw"
export CLAWSAT_OPENCLAW_ARTIFACTS="[\"$OPENCLAW_TEST_SDK_ROOT\"]"
ln -s "$OPENCLAW_TEST_SDK_ROOT" node_modules/openclaw
npm test -- --test-reporter=tap
npm run verify:installed
```

Remove only the SDK symlink and temporary SDK directory created for your own test after it finishes. Daily tracking detects upstream changes; it does not automatically change supported versions or publish a release. [Dependabot](.github/dependabot.yml) proposes weekly npm and GitHub Actions updates. Review dependency and SDK compatibility before merging those updates. Actions are pinned to immutable commits, workflows have read-only repository permissions and time limits, and superseded runs are cancelled. No workflow publishes packages, tags or deployments.

### Agent-outcome SDK compatibility

ClawSat uses the public `GetReplyOptions.onAgentRunTerminalOutcome` callback and the public `readAgentRunTerminalOutcome` export from `openclaw/plugin-sdk/channel-inbound`. It never reads the private symbol directly. Any callback value other than `completed` suppresses synthesis for that turn; later notifications cannot erase a non-success outcome. This includes the `aborted` value emitted by both checked 2026.12.x packages. Dispatch rejection, delivery errors and the caller's abort signal remain independent checks.

| OpenClaw | Evidence for this change |
| --- | --- |
| [2026.11.10 SDK export](https://github.com/openclaw/openclaw/blob/v2026.11.10/src/plugin-sdk/channel-inbound.ts#L56-L59) | CI executes the full SDK-backed suite and native installed-package discovery against the published package. The legacy reader recognizes `completed` and `failed`; source links identify the public contract. |
| 2026.11.33 | CI executes the full SDK-backed suite and native installed-package discovery. The outcome reader still uses the legacy status set; the Unicode renderer follows the newer contract. |
| 2026.12.13 | Existing local SDK package: offline account registration/routing and agent-tool registrar/approval fixtures; installed dispatch/runner code forwards the callback and can report `aborted`. |
| 2026.12.16 | CI executes the full SDK-backed suite and native installed-package discovery on Node 24 and 26; the public reader and callback include aborted outcomes. |
| [2026.12.18-beta.2 SDK export](https://github.com/openclaw/openclaw/blob/v2026.12.18-beta.2/src/plugin-sdk/channel-inbound.ts#L65-L68) | CI executes the full SDK-backed suite and native installed-package discovery. An isolated beta-host check also validates the candidate configuration/import and synthetic speech conversion; this is not a live gateway hearing test. |

The test-only outcome fixture classifies stable November patches from 2026.11.33 onward as the legacy `completed`/`failed` contract, verified in upstream source for 2026.11.33 and 2026.11.34. This is separate from the renderer contract and avoids a new exact-version exception for every extended-stable patch. Newer or unverified release lines (including prereleases) retain strict modern outcome assertions. The fixture never chooses its expectation from the reader's observed output: a contract change still fails CI. Boundary tests use synthetic future patch versions; they do not prove compatibility with unpublished packages.

The declared minimum stays 2026.11.10. A compatibility range is not evidence that every intermediate or future release was tested. The version-independent adapter regressions use controlled callbacks; the SDK fixtures do not run a real model or prove a complete live voice turn. No new hardware, audibility or native Windows run is implied by these checks.

### Conversation tool SDK checks

The installed-host fixture also checks the native registrar's `promptGuidance`, executes the host's unchanged callable-tool guidance filter, and reads the real manifest loader's normalized loading metadata. OpenClaw 2026.11.10/November extended-stable and 2026.12.6 ignore the `loading` hint; 2026.12.16 and newer tested hosts retain it. On those hosts, a separate native planner check uses resolver-shaped tool metadata to verify direct selection. It is not a complete manifest-to-resolver or model execution proof. These fixture boundaries do not replace selected-model and microphone acceptance for a natural closing acknowledgement.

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
