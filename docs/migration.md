# Upgrading ClawSat

[Documentation](README.md) · [Release history](https://github.com/reisball/clawsat/blob/main/CHANGELOG.md)

## Choose the guide for your build

If you installed [ClawHub version 0.1.1](https://clawhub.ai/reisball/plugins/clawsat) or the corresponding GitHub release, follow the [v0.1.1 guides](https://github.com/reisball/clawsat/tree/v0.1.1/docs). The [current source build](../README.md#build-from-source) targets 0.2.0 and produces `reisball-clawsat-0.2.0.tgz`. These guides describe that unreleased build.

Earlier development checkouts used the same `reisball-clawsat-0.1.1.tgz` filename as the published release. For those archives, use the bundled guides and check the installed CLI options. Record the source commit with `git rev-parse HEAD` when building locally.

| Capability | [v0.1.1](https://github.com/reisball/clawsat/tree/v0.1.1/docs) | [0.2.0 development build](README.md) |
| --- | --- | --- |
| Terminal pairing and manual environment keys | Available | Available |
| Verify with a retained key and recover after a confirmed physical reset | Available | Available |
| Retry a rejected first key without resetting, after fresh checks and approval | Unavailable | [`--retry-provisioning`](voice-pe-setup.md#explicitly-rejected-first-key) |
| Owner-initiated agent setup | Unavailable | [`clawsat_setup`](agent-setup.md) |
| Yamaha MusicCast playback | Unavailable | [Per-device output](musiccast.md) |
| Local listener for HTTP-only accounts | Required | No listener needed |
| Local replies longer than 90 seconds | Can be cut short | Rejected before publishing a URL |
| Missing environment key or HTTP token | Can prevent account startup | Skips that device if a usable sibling remains |

If the source of your archive is unclear, check the installed guides and `openclaw clawsat setup --help`. Never substitute `--retry-after-reset` for a missing provisioning option.

## Preserve an existing setup

1. Back up the Gateway profile and managed credentials together using your protected backup procedure. Keep the same environment variables available to the service.
2. Preserve device IDs, hostnames, credential references, agent bindings and playback settings. Updating the plugin does not require pairing a working device again.
3. [Install the intended archive](../README.md#installation). Review any [OpenClaw installation prompts](https://docs.openclaw.ai/cli/plugins), especially before replacing an existing installation.
4. Validate the configuration, check that the Gateway applied it and [test each speaker](setup.md#4-check-the-first-reply). If a device is missing, check [credential diagnostics](diagnostics.md#unavailable-device-credentials) first.

## Earlier external receiver settings

If a pre-release configuration used Regisseur-specific settings, move the receiver endpoint and token variable name to [`externalAudio`](http-audio.md#regisseur-example) and set `output` to `http` on that device. Keep receiver policy on the receiver.

[Configuration reference](configuration.md) · [Troubleshooting](diagnostics.md)
