---
name: clawsat-voice-pe-setup
description: Onboard or recover a Wi-Fi-connected ESPHome Voice PE through native owner-approved ClawSat tools.
---

1. Use the packaged agent setup guide (`docs/agent-setup.md`). Wi-Fi enrollment
   via Improv is separate; never reset a working satellite merely to inspect it.
   Ask for the new/reset Voice PE's LAN IPv4, then call `clawsat_setup` action
   `inspect`. No keys or Wi-Fi passwords belong in tool arguments or chat.
2. Explain the reported hostname, MAC, firmware and selected first-key mode.
   These are device reports, not independently authenticated identity. Ask the
   person to physically identify the Voice PE on their trusted LAN.
   Modern zero-PSK Noise requires explicit provisioning support and does not
   authenticate bootstrap identity. Legacy stock 26.4.0/2026.3.2 sends the first
   key IN PLAINTEXT; observers/spoofers can learn it. Never write-downgrade.
3. Ask the room and only genuinely missing gateway playback settings; reuse
   configured settings. Port defaults to 8744; ID defaults to the reported
   hostname. Call `plan` with the inspection ID and settings, explain the exact
   target/mode, then `apply` with only the plan ID. Let OpenClaw obtain native
   allow-once/deny approval. The caller must be an owner, but native approval
   policy can allow command-authorized chat participants, configured plugin
   approvers or operator approval clients to resolve it. Prefer an owner DM;
   do not promise an owner-only resolver. Never simulate approval, run the interactive CLI,
   type human consent or create a substitute approval mechanism.
4. Plans expire after ten minutes at admission and are single-use. Once
   admitted, a run can finish encrypted verification/configuration after expiry,
   while current authority and cancellation remain enforced. After cancellation,
   stale plans or changed authority, stop; inspect/plan again if requested.
   A retained key means normal recovery is verify-only: inspect with original
   MAC/ID/hostname, current IP and recovery `verify`, then plan/apply normally.
   Do not read, print, copy, delete or move protected credentials.
5. Distinguish explicit rejection from uncertain or acknowledged-but-unverified
   writes. A timeout/failed authentication is not proof of an unpaired device.
   Explicit `retry-provisioning` recovery requires fresh first-key support and
   native approval to resend the SAME retained key once without a reset.
   Only after the person actually physically resets that same unconfigured
   Voice PE and rejoins Wi-Fi may you choose `retry-after-reset`, set
   `physicalResetConfirmed: true` in its plan and obtain the corresponding
   native approval. Never combine recoveries, replace keys or retry an
   ambiguous recovery write automatically. Return to verify-only and check
   the device/configuration state.
6. On success check configuration activation and channel enablement (existing
   disabled state is preserved). Ask the person to speak a short test question
   and confirm they heard this Voice PE's reply. Do not claim audibility or
   hardware acceptance from offline tests or encrypted connectivity.
