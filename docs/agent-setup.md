# Agent-guided Voice PE setup

[Documentation](README.md) · [Terminal setup](voice-pe-setup.md) · [Release differences](migration.md)

An OpenClaw owner can ask an agent to add a Wi-Fi-connected Voice PE using the bundled skill and `clawsat_setup`. This path requires the development build on Linux or macOS. It shares the terminal setup's [protected key store](voice-pe-setup.md#protected-key-storage) and pairing checks.

Use a private owner conversation. Only an owner can invoke setup. OpenClaw's native approval policy determines who can resolve the prompt. That may include command-authorized chat participants, configured plugin approvers or an operator approval client. The person approving may differ from the requester.

## Sequence

[Join the device to Wi-Fi](voice-pe-setup.md#1-join-the-lan) first. The tool does not enroll Wi-Fi or create a second network. Replace the example address with the device's actual LAN IPv4.

> Inspect the new Voice PE at 192.0.2.20. Show me which device you found and the pairing mode before making any changes.

### 1. Inspect the target

The agent calls `inspect` with the IP. It reads the hostname, MAC, supported mode and bounded firmware version fields. It omits unsafe version strings and creates or sends no new key.

Inspection tries zero-PSK Noise first. Only an explicit plaintext protocol indicator permits a separate, read-only legacy inspection. Timeouts and ambiguous errors stop the attempt. Key writes never downgrade.

**Physically verify the reported target.** Compare the name and MAC with your router. These values come from the device. Modern pairing requires explicit provisioning support and cannot authenticate the bootstrap peer. Legacy stock Voice PE 26.4.0 with ESPHome 2026.3.2 sends the first key **in plaintext**, exposing it to LAN observers or impersonators. Review the [pairing modes](voice-pe-setup.md#3-choose-the-pairing-mode) before proceeding.

### 2. Review the plan

Give the agent the room and any missing Gateway playback settings. The agent calls `plan` with the inspection ID. Existing playback settings take precedence. The port defaults to 8744. The proposed device ID uses the first 40 characters of the lowercased hostname. Choose a [valid, unique ID](configuration.md#device-settings) if needed.

Use a literal room name up to 100 characters. Environment templates such as `${ROOM}` are rejected anywhere in the name. If the complete approval text would exceed the Gateway display limit, shorten the name or replace unusual spaces and plan again.

### 3. Approve once or deny

The agent calls `apply` with the plan ID only. Review the native ClawSat prompt for IP, hostname, MAC, device ID, room, playback address and port, mode and recovery action. It also discloses the configuration append and enabling the channel if unset. Deny the request if any detail is unexpected.

After an allow-once decision, setup locks the credential, rechecks the plan and verifies the selected mode. A first-key write requires durable storage and is attempted at most once. A fresh encrypted connection must succeed before the configuration is appended. Existing devices, defaults, unrelated settings and an explicitly disabled channel are preserved.

### 4. Confirm the result

Check channel activation and [listen for a reply](setup.md#4-check-the-first-reply). A verified encrypted connection alone cannot establish that the speaker works.

## Plan lifetime and approval

Inspection and plan IDs are bound to the requester and conversation. Each expires after ten minutes. A different requester or conversation cannot use the plan to display the target. An admitted apply consumes its plan even if interrupted. Expiry after admission does not interrupt verification or configuration following a write.

Only an allow-once resolution of ClawSat's own native prompt admits that invocation. Another hook's approval cannot substitute for it. Current authority and cancellation checks continue through the configuration write. After denial, cancellation or expiry, start a fresh inspection and plan if requested. Never share keys, read credential files, simulate approval or have the agent enter CLI consent.

## Interrupted or rejected pairing

Check the current device list first. If the device is absent, give the agent the original MAC, ID and hostname plus the current IP. Each recovery uses a fresh inspection, plan and native approval. Recovery remains bound to the inspected credential. A changed record requires a new inspection.

| Recovery action | When to use it | Effect |
| --- | --- | --- |
| `verify` | Default with a retained key, including an uncertain first write | Verifies the encrypted connection without sending a device key. Successful verification can append configuration and enable an unset channel. |
| `retry-provisioning` | Explicit rejection or fresh evidence that the same device still supports first-key provisioning | After new checks and approval, sends the same retained key once without a reset. |
| `retry-after-reset` | The person already physically reset this same unconfigured Voice PE and rejoined Wi-Fi | Requires `physicalResetConfirmed: true` in the plan and reset-specific approval to send the same retained key once. |

A timeout or failed authentication never proves a device is unpaired. Never combine actions or replace retained keys. If a new-device plan encounters a retained key, start recovery inspection. After an uncertain recovery write, stop, check the configured devices and return to verification.

## Validation boundary

Offline tests exercise immutable plans, ownership, approval requests, replay, expiry, cancellation, recovery and configuration preservation. The OpenClaw 2026.12.13 artifact test checks the actual tool registrar, name normalization, approval notifier and rendered warning limits in isolation. It substitutes schema diagnostics and lifecycle adapters. Live approval delivery, the complete plugin loader, the minimum host's agent setup path and hardware audibility need separate validation.

[Terminal recovery](voice-pe-setup.md#if-interrupted-or-unverified) · [Diagnostics](diagnostics.md)
