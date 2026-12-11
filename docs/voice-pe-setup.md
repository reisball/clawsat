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

**If interrupted or unverified:** check the device's identity, address, and
whether it has already been added to the current profile. If not, rerun with
the original MAC, ID and hostname. A normal run uses the retained key only
for fresh encrypted verification; it never sends it in a provisioning request.
If verification fails, stop and check the address and physical device. Do
not move, delete, or replace the key.

Only if the device is not configured in this profile and you have physically
factory-reset **that same Voice PE** and rejoined it to Wi-Fi, run
`openclaw clawsat setup --retry-after-reset`. Enter the original MAC, ID and
hostname and its current IP. Select its supported first-key mode (never use
plaintext as a fallback). The terminal asks for a reset-specific confirmation
that includes the MAC and, for legacy, explicitly confirms sending in
plaintext. After reconnecting and verifying first-key mode and identity,
setup sends the **same** protected key once; it creates no replacement. If
the request outcome is uncertain, stop, check the device and config, and use
normal verification, not another reset retry.

If the file itself cannot be read, have the gateway operator restore the
private file and permissions from backup before retrying. A known existing
key can instead be used with the
[manual environment-backed configuration](../README.md#configuration).
