# Contributing to ClawSat

ClawSat is a JavaScript ES-module channel plugin connecting ESPHome voice
satellites directly to OpenClaw. It is not a firmware project or a Home Assistant
integration. The verified device is the Home Assistant Voice Preview Edition
with stock ESPHome firmware; other devices are unverified. Read the
[README](README.md) and [setup guide](docs/voice-pe-setup.md) for supported pairing
modes, platform limits, and network requirements.

## Issues

Use the repository's [issue templates](https://github.com/reisball/clawsat/issues/new/choose)
for defects, investigations, and feature requests. Include:

- The problem or requested behavior, expected versus actual results, and impact.
- Reproduction steps or a minimal example, with sanitized evidence. State when
  something is intermittent or has not been reproduced.
- Relevant ClawSat, OpenClaw, Node.js, OS, device and firmware versions, plus the
  configured output mode when relevant.
- Acceptance criteria: observable results that would resolve the issue.

Distinguish a verified defect from an investigation request. Separate observations
from suspected causes; a failed test or missing reply alone does not establish
which component failed. Check existing issues and upstream documentation before
opening a duplicate or proposing a workaround.

## Local development

Use Node.js **22.20 or later** and npm. From a repository checkout:

```sh
npm ci
npm test
npm pack --dry-run
```

`npm ci` installs the locked dependencies and runs `prepare`. Both `pretest` and
`prepack` also run `scripts/prepare-onboarding-sdk.mjs`. It generates the private,
version-checked onboarding SDK under ignored `dist/onboarding-sdk/` from the
pinned `esphome-client` dependency. Do not edit that generated directory or the
installed dependency; change the preparation script and its regression tests
when an SDK correction is needed.

There is no separate compile, lint, or type-check script. To regenerate the SDK
explicitly, use `npm run prepare`. To create the installable archive, use
`npm pack`; inspect its contents before installing it on a test gateway. The
package is currently marked private; preparing an archive is not publication.
Generated archives, `dist/`, and `node_modules/` must not be committed.

## Tests and compatibility

`npm test` runs the Node.js test runner over `test/*.test.mjs`. Add focused
regression tests for changed behavior, including relevant failure, cancellation,
reconnect, routing, and credential-handling paths. Documentation-only changes
need accurate commands, valid links, and a check for stale examples.

The automated suite uses fixtures and SDK doubles, including local HTTP tests;
it does not prove a live OpenClaw dispatch, firmware compatibility, or audible
speaker playback. Report offline tests separately from live gateway and hardware
checks. For hardware changes, record the tested versions and output mode, whether
the first reply and follow-up were actually heard, and relevant failure and
reconnect behavior. Mark untested behavior explicitly. See
[Diagnostics and validation](docs/diagnostics.md).

Use OpenClaw's supported plugin SDK interfaces for routing, STT, dispatch, and
TTS rather than parallel implementations. The current manifest declares
`pluginApi >=2026.11.10` and records build version `2026.12.3`; these declarations
are not evidence that every host version was tested. For SDK or dependency
changes, identify the affected interfaces and versions, add regression coverage,
and state the exact versions actually checked and any remaining compatibility
gaps. Runtime audio conversion requires `ffmpeg`; live checks also need an
appropriately configured gateway with STT/TTS and an authorized test device.
Do not reset, re-pair, deploy to, or otherwise alter someone's device merely to
validate a contribution without their agreement.

## Branches, commits, and pull requests

Discuss substantial changes in an issue before implementation. Use an
issue-linked branch such as `docs/issue-15-contribution-guidance`, focused commits
that reference the issue (for example, `Refs #15`), and a pull request scoped to
that issue. Keep unrelated cleanup separate.

Use real Markdown headings, lists, fenced code blocks, and checklists in issue
and PR bodies, not literal escape sequences in place of line breaks. Explain
what changed and why, link the issue, list the commands and results of checks,
and disclose unverified behavior. Update
relevant setup, configuration, diagnostics, or other documentation when behavior
changes. Use the repository-local PR template and mark non-applicable checks as
such; do not claim tests or hardware acceptance that were not performed.

## Sensitive data

Never commit or paste ESPHome Noise keys, bearer tokens, passwords, credential
files, protected environment values, recordings, or real voice transcripts into
issues, PRs, logs, or test fixtures. Keep credentials in protected storage and
refer to environment-variable names or credential identifiers in examples.
Use synthetic audio and text, example addresses such as `192.0.2.20`, and fictitious
device identifiers. Sanitize device addresses, MACs, hostnames, room names,
playback URLs, and other identifying or private data before sharing evidence.
Keep enough non-sensitive context to reproduce the result. If a secret is
exposed, revoke or rotate it and notify the repository maintainer privately;
redacting the latest message or commit alone is not sufficient.
