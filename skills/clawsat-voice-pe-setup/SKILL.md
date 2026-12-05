---
name: clawsat-voice-pe-setup
description: Guide a person adding a new or reset ESPHome Voice PE to ClawSat on their existing LAN.
---

1. Explain that Wi-Fi enrollment and API pairing are separate. If the new
   satellite is offline, point the operator to the Voice PE setup guide for
   Improv. Do not suggest a reset for a working satellite.
2. Ask the operator to verify the device's LAN IPv4, ESPHome hostname and MAC
   in their router and physically identify that Voice PE. Ask what local
   device ID and room name they want; do not ask for a pairing key or Wi-Fi
   password.
3. Have the operator run the plugin's interactive setup command,
   openclaw clawsat setup, on the gateway host, as its OS user and in its
   configured OpenClaw profile. Keep the key and device-write consent inside
   that terminal. Do not run, automate, or confirm the command for them.
4. Explain the two modes without suggesting fallback: legacy stock Voice PE
   26.4.0 sends its first key in plaintext only after specific confirmation;
   modern zero-PSK Noise requires explicit provisioning support and does not
   authenticate the device during bootstrap. Reconnect proves only that the
   responding peer holds the new key; it cannot detect bootstrap interception.
5. On an uncertain result, explain that a normal rerun with the original MAC,
   ID and hostname verifies the retained key without sending it again. If it
   fails, stop and follow "If interrupted or unverified" in the guide. Only
   after the operator physically factory-resets the same unconfigured device
   and rejoins Wi-Fi may they use `openclaw clawsat setup --retry-after-reset`
   to send the same retained key once, with target-specific confirmation.
   Never suggest plaintext as a fallback. Do not read, print, copy, move or
   delete files under credentials/clawsat.
6. On success, ask the operator to speak a short test question and confirm they
   heard the reply on that Voice PE. Connection evidence does not prove sound.
