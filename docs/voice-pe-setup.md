# Set up a Voice PE on your existing LAN

ClawSat pairs directly with the stock Voice PE's ESPHome Native API. No Home
Assistant, external ESPHome API client, or second Wi-Fi network is needed.

1. **Reset if needed, then join Wi-Fi.** On a previously paired device with
   a lost key, hold the center button without turning the dial and follow
   the spoken instructions. Reset clears Wi-Fi and the API key. Skip reset
   for a new device and skip Wi-Fi enrollment if it is already on your LAN.
   Use [Improv Wi-Fi](https://www.improv-wifi.com/) in Chrome or Edge near
   the device: choose **Improv via BLE**, select the Voice PE, and press the
   center button when prompted. USB Improv is an alternative.
2. **Identify the device.** In your router, verify its LAN IPv4 address, MAC,
   and ESPHome hostname (without the .local suffix). If unsure, power-cycle
   the intended device and check which router entry disappears and returns.
   Don't run another device setup client in parallel.
3. **Pair and add it.** With ClawSat installed and enabled, run
   `openclaw clawsat setup` on the Linux or macOS gateway as its OS user, in
   the same OpenClaw profile. Enter the device details, a unique ID and its
   room, and on first setup the gateway LAN IPv4 and playback port. Select
   the mode for the confirmed device:
   - **Zero-PSK Noise:** ESPHome 2026.7.0 or later **and** a firmware build
     advertising first-key provisioning. Zero-PSK encrypts the bootstrap
     traffic but does not authenticate the device; use your trusted LAN.
   - **Legacy plaintext:** stock Voice PE 26.4.0 / ESPHome 2026.3.2, new or
     freshly reset, at a private, link-local or CGNAT IPv4 address. The first key travels **in plaintext**, and anyone able
     to observe or spoof that LAN traffic could learn the key or impersonate
     the device. Use only if you accept that risk on your existing trusted
     LAN. Setup requires target-specific confirmation and never falls back
     from Noise to plaintext.
4. **Listen.** After setup reports fresh encrypted verification, check the
   gateway applied the configuration and has STT/TTS configured. Release any
   previous Assist owner: only one Native API client can own the Assist
   subscription. Say the wake word and ask a short question. Confirm
   the reply is audible on that Voice PE; if adding another satellite, also
   check a previously paired one.

The plugin writes the new key to a private file under the OpenClaw profile's
state directory (`credentials/clawsat`) and reads it back before sending it.
Use an established OpenClaw state directory (not a symlink) on a filesystem
that supports syncing files and directories. The OpenClaw user must own the
state and `credentials` directories; neither may be writable by group or
others. ClawSat does not change their permissions. Setup stops before sending
the key if it cannot confirm the write is durable.
Only the credential identifier goes in the normal configuration. Keep the
guided device's ID and hostname unchanged; the stored key is bound to them.
Do not copy the key into chat, Git, logs, or configuration. Back up the
credential files and configuration together using your protected gateway
backup process.
Existing environment-backed devices remain unchanged.

**Local permission failures:** setup names a missing/linked state root, unsafe
ownership or writable parent, non-private key storage, unreadable/invalid key
record, or denied/read-only filesystem access. Use the intended profile and
gateway OS user. Have the gateway operator inspect the existing paths before
correcting them: `credentials/clawsat` must be a real private directory
(mode `0700`), and its key files must be regular private files (mode `0600`),
not links. Preserve keys and backups; do not delete the directory, run setup as
another user, or reset the device to work around a local permission error.
Setup does not repair ownership or permissions automatically.

**Cancel or close input:** Ctrl-C and EOF cancel setup. The result states
whether a connection was only attempted or device contact was confirmed, a
device key request was attempted, a protected key was retained (or may have
been created), and whether configuration was written or its commit remains
unconfirmed. If the key cannot be read back, matched, or confirmed durable,
its retention is reported as unconfirmed: have the gateway operator inspect
the existing file or protected backup before retrying; do not delete or
replace it. Cancellation before a key request
does not send one. Cancellation during a write waits for that operation to
settle; it cannot undo a key already sent or a configuration commit. Keep any
retained key and use the recovery instructions below; if configuration was
written or is uncertain, check the current device list before rerunning.

**If interrupted or unverified:** check the device's identity, address, and
whether it has already been added to the current profile. If not, rerun with
the original MAC, ID and hostname. A normal run uses the retained key only
for fresh encrypted verification; it never sends it in a provisioning request.
If verification fails, check the address and physical device. Do not move,
delete, or replace the key.

**Explicitly rejected first key:** a rejection means the request was not
accepted, not that a reset is needed. If the same device remains unpaired
on your existing LAN, run
`openclaw clawsat setup --retry-provisioning`. Enter the original MAC, ID
and hostname and current IP. Select its supported first-key mode yourself;
never select plaintext as a fallback. Setup freshly checks identity and
first-key support before asking for target-specific approval to send the
**same** stored key once. For legacy, approval explicitly says plaintext.
It reconnects and repeats those checks after approval, checks key durability,
and only then sends. A paired device or failed check stops without sending.
No key is replaced and no reset or Wi-Fi re-enrollment is needed if those
checks pass.

**Unknown or acknowledged-but-unverified result:** neither proves that the
device is unpaired. Start with normal verify-only setup; do not loop retries.
If it authenticates, the device holds the retained key and can be added.
Explicit provisioning recovery is permitted only on fresh positive evidence
of the same device's selected first-key mode, never inferred from failed
authentication or a timeout. Any uncertain recovery write stops with the key
retained; return to normal verification and inspect device/config state.

**Physical reset recovery:** only if you actually factory-reset that same,
not-yet-configured Voice PE and rejoined Wi-Fi, use
`openclaw clawsat setup --retry-after-reset`. It also sends the same retained
key once, after fresh checks and reset-specific approval. This is an
alternative, not a prerequisite for recovering a rejected first key. Do not
combine the two recovery flags.

If the file itself cannot be read, have the gateway operator restore the
private file and permissions from backup before retrying. A known existing
key can instead be used with the
[manual environment-backed configuration](../README.md#configuration).
