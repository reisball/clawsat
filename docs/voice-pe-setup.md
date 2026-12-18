# Set up a Voice PE on your existing LAN

[Documentation](README.md) · [First device](setup.md) · [Agent-guided setup](agent-setup.md)

Use this guide to pair a new or reset Home Assistant Voice Preview Edition from a Linux or macOS terminal. For the release archive, follow the [v0.1.1 guide](https://github.com/reisball/clawsat/blob/v0.1.1/docs/voice-pe-setup.md). With an existing Noise key, including on native Windows, use [manual configuration](setup.md#use-an-existing-noise-key).

**If a previous setup stopped, start with [recovery](#if-interrupted-or-unverified).** Keep any retained key. A failed connection alone is no reason to reset a device.

## 1. Join the LAN

Skip Wi-Fi enrollment if the satellite is already online. A new Voice PE does not need a reset. If you have lost the key to a previously paired device, first check protected backups. A factory reset clears Wi-Fi and the API key. If a reset is necessary, hold the center button without turning the dial and follow the spoken instructions.

1. Open [Improv Wi-Fi](https://www.improv-wifi.com/) in Chrome or Edge near the device. Choose **Improv via BLE**, select the Voice PE and press its center button when prompted. USB Improv is another option.
2. Connect it to your trusted LAN. Wi-Fi enrollment and ESPHome API pairing are separate steps.
3. Check the LAN IPv4 address, MAC address and ESPHome hostname in your router. If unsure, power-cycle the intended device and check which router entry disappears and returns. Avoid running two setup clients at once.

## 2. Open setup on the Gateway

[Install and enable ClawSat](../README.md#installation). Use an interactive terminal as the Gateway's OS user, in the same OpenClaw profile. Check the [storage requirements](#protected-key-storage) first.

```sh
openclaw clawsat setup
```

Enter the device's IPv4 address, hostname without `.local`, MAC, a unique [device ID](configuration.md#device-settings) and a room. Use literal room text without environment templates. Guided setup adds a local speaker. It reuses existing playback settings and asks for any missing Gateway LAN IPv4 address or playback port, including when adding the first local speaker to an HTTP-only account. Press Enter to accept port 8744.

## 3. Choose the pairing mode

| Terminal choice | When it applies | What to verify |
| --- | --- | --- |
| 1 · Zero-PSK Noise | ESPHome 2026.7.0 or later with firmware advertising first-key provisioning | The bootstrap traffic is encrypted, but the zero key cannot authenticate the device. Confirm its physical identity on a trusted LAN. |
| 2 · Legacy plaintext | New or freshly reset stock Voice PE 26.4.0 with ESPHome 2026.3.2 and API encryption support | **The first key travels in plaintext.** An observer or impersonator on the LAN could learn it. Only proceed on a trusted private, link-local or CGNAT address if you accept this risk. |

Check the target and mode before typing the exact confirmation shown in your terminal. The CLI never switches modes automatically. Never choose plaintext as a workaround for a failed encrypted connection.

Setup reconnects after confirmation and checks the target again. It stores a new key durably and reads it back before sending it. A fresh encrypted connection must verify the device before setup appends the configuration. This check cannot detect interception during initial pairing.

## 4. Listen for the reply

Check the channel is enabled, [bind the device to an agent](setup.md#3-select-an-agent) and make sure the Gateway applied the configuration. Only one Native API client can own Assist. Release any previous owner and ask a short question after the wake word. Confirm the reply is audible on the correct Voice PE. Test any previously paired satellite too.

## Protected key storage

ClawSat stores keys under `credentials/clawsat` in the OpenClaw profile's state directory. Normal configuration contains only a credential reference. Keep the guided device ID and hostname unchanged. Back up the configuration and credentials together using protected Gateway backups. Keep keys out of logs, chat, shell commands and Git.

| Path | Requirement |
| --- | --- |
| State root | Existing real directory, owned by the Gateway user. No symlink or group/other write access. |
| `credentials` | Owned by that user with no group/other write access. |
| `credentials/clawsat` and its key files | Real private directory (0700) and regular private files (0600). No links. The filesystem must support syncing files and directories. |

### Local permission failures

If setup reports a missing root, unsafe parent, non-private storage, invalid record, read-only filesystem or access error, check the selected user and profile. Have the Gateway operator inspect ownership, permissions and backups. ClawSat does not repair permissions. Do not delete files, switch users or reset the device to work around a local error.

### Cancel or close input

Ctrl-C or EOF cancels setup. The result distinguishes attempted and confirmed contact, possible and confirmed key retention, key-write attempts and configuration changes. A cancellation before the device key request prevents it. Cancellation during a write waits for it to settle and cannot undo a write already made.

## If interrupted or unverified

1. Check whether the current profile already contains the device. If a configuration write was uncertain, inspect the device list before doing anything else.
2. If the device is absent and a protected key exists, rerun `openclaw clawsat setup` with the original MAC, device ID and hostname, plus its current IP. Normal recovery verifies over an encrypted connection without sending a provisioning request.
3. If verification fails, check the address and physical device. If retention is unconfirmed or the file is unreadable, stop and have the Gateway operator inspect the existing record or restore a protected backup. Never replace, move or delete the key.

### Explicitly rejected first key

On the development build, if the same unpaired device still supports first-key provisioning, use the following command. No reset or Wi-Fi re-enrollment is needed if the checks pass.

```sh
openclaw clawsat setup --retry-provisioning
```

Enter the original identifiers and current IP. Select the confirmed mode. Setup checks the identity and first-key support before and after consent, confirms the retained key is durable and sends the **same key once**. Legacy approval explicitly warns about plaintext. A paired device or failed check stops the attempt.

### Unknown or acknowledged but unverified write

Return to ordinary verify-only recovery. A timeout, failed authentication or missing acknowledgement cannot establish that the device is unpaired. Require fresh positive evidence of first-key support before considering explicit provisioning recovery. If a recovery write is uncertain, stop, check the device list and return to verification. Never loop retries.

### Physical reset recovery

Only if you **already physically factory-reset this same, still unconfigured Voice PE** and rejoined it to Wi-Fi, use the reset-specific command.

```sh
openclaw clawsat setup --retry-after-reset
```

It requires fresh checks and reset-specific approval to send the same retained key once. Never combine the two recovery flags.

[Check the first reply](setup.md#4-check-the-first-reply) · [Diagnostics](diagnostics.md)
