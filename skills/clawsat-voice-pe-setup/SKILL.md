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
5. Distinguish an explicit rejection from an unknown write or an acknowledged
   but unverified write. After explicit rejection, do not demand a reset of
   a still-unpaired LAN device: have the operator use
   `openclaw clawsat setup --retry-provisioning` with the original MAC, ID,
   hostname and current IP. This is explicit approval to resend the SAME
   retained key once, not permission to replace it. The core freshly checks
   identity and the selected first-key mode before consent and again on a
   fresh connection afterwards. Keep approval in the terminal, including
   the plaintext warning for legacy. Never suggest downgrade/fallback.
   For an uncertain result, normal setup remains verify-only; a timeout or
   failed authentication is not evidence that the device is unpaired.
   Provisioning recovery requires fresh positive evidence, not that inference.
   If a recovery write is uncertain, stop retries and return to normal
   verification/check device and config as described in the guide.
   Only if the operator actually factory-resets the same unconfigured device
   and rejoins Wi-Fi may they instead use `--retry-after-reset`. Do not
   combine recovery flags or read, print, copy, move or delete files under
   credentials/clawsat. Use the existing core for any future front end;
   this workflow does not provide an agent pairing tool.
6. On success, ask the operator to speak a short test question and confirm they
   heard the reply on that Voice PE. Connection evidence does not prove sound.
