# Agent-guided Voice PE setup

An OpenClaw owner can invoke setup for a Wi-Fi-connected Voice PE without a terminal using
the bundled skill and `clawsat_setup`. Linux/macOS gateways use the same protected
key store and pairing core as the [interactive setup](voice-pe-setup.md).
The tool caller must be an owner. Native approval resolvers follow OpenClaw's
approval policy: command-authorized chat participants, configured plugin approvers
or an operator approval client may resolve a request. This is not a guarantee
that the resolver is the invoking owner. Prefer an owner DM for setup.
Wi-Fi enrollment still happens through Improv on the existing LAN; this tool
does not configure Wi-Fi, add a WLAN or use another ESPHome client.

## Sequence

1. Join the new/reset Voice PE to Wi-Fi and give the agent its LAN IPv4.
2. The agent calls `inspect` with that IP. This is read-only: it reports name,
   MAC, bounded firmware version tokens and supported mode, without creating or
   sending a key. Unsafe/non-version firmware fields are omitted.
   Modern zero-PSK Noise is tried first. Only an explicit plaintext protocol
   indicator permits a separate read-only legacy inspection; timeouts and
   ambiguous failures stop. Key writes never downgrade.
3. The agent explains the discovered target and mode. Name and MAC are
   **device reports, not independently trusted identity**. Physically identify
   the Voice PE and trust the LAN before proceeding.
4. Tell the agent the room and any missing gateway LAN playback address/port.
   Existing playback settings are reused; the default port is 8744.
   Room names must be literal text; configuration environment templates
   such as `${ROOM}` are rejected, including when embedded in other text.
   The device ID defaults to its reported hostname; choose another if necessary.
   The agent calls `plan` with the inspection ID and those settings. If the
   gateway-rendered approval would exceed its display limit, planning refuses;
   shorten the room text or replace unusual spaces before planning again.
5. The agent calls `apply` with only the returned plan ID. OpenClaw presents
   native target-specific approval for that exact address/name/MAC, ID, room,
   playback settings, mode and recovery action. All modes disclose configuration
   append and conditional channel enablement. Plans from another conversation or
   requester are rejected before displaying target details. Allow once or deny.
   Legacy stock Voice PE 26.4.0 / ESPHome 2026.3.2 sends the first key
   **in plaintext**; observers/spoofers may learn it. Modern provisioning needs
   the explicit firmware support flag; zero-PSK Noise still does not authenticate
   the bootstrap peer. Neither mode detects bootstrap interception.
6. Only after approval does the core lock the managed key, durably retain it,
   recheck the selected device/mode on a fresh connection, send at most once,
   verify a fresh encrypted connection and append configuration. Existing
   devices, defaults, unrelated settings and an explicitly disabled channel
   remain unchanged. Current invocation authority is checked again at effects
   and by the native configuration write guard.
7. Check that the configuration was applied and the channel is enabled.
   Speak a short question and confirm you **heard the reply on this Voice PE**.
   Encrypted connectivity alone does not establish audibility.

Inspection/plan IDs are ephemeral, conversation-bound and expire after ten
minutes at admission. Once an apply is admitted, expiry does not cut off
verification/configuration after a key write; current authority and cancellation
still gate effects. An admitted apply consumes its plan even if interrupted.
Only resolution of ClawSat's own native prompt with allow-once admits that
invocation; another hook's substituted approval is insufficient. Denial/cancellation
does not authorize a retry; inspect/plan again and obtain native approval.
Never ask for or display keys, read credential files, run the CLI for the
person or type its consent text.

## Interrupted or rejected pairing

A retained key is not permission to resend it. Ordinary recovery is
**verify-only**. Supply the original reported MAC, ID and hostname from the
earlier setup result, plus current IP, to `inspect` with `recovery: "verify"`;
then plan and approve normally. Verify-only still appends configuration and
can enable the channel if its enabled setting is unset; native approval discloses
those effects. Do not copy or delete protected key files.
Recovery is bound to the credential inspected for that plan. If it changes,
setup refuses before sending and requires fresh inspection and approval.

After explicit rejection, or when freshly demonstrated first-key support
warrants an explicit recovery, `recovery: "retry-provisioning"` re-inspects the
same device and requires native approval to resend the **same retained key
once**, without resetting. Failed authentication is not evidence that a
device is unpaired. Never infer permission to resend from a timeout.

Only after the person physically factory-resets that same unconfigured Voice PE
and rejoins Wi-Fi may the agent inspect with `recovery: "retry-after-reset"`.
The subsequent plan requires `physicalResetConfirmed: true`, and the native
approval repeats that confirmation. Recovery actions are mutually exclusive.
No key is replaced. An uncertain recovery write stops rather than looping;
return to verify-only and check the current device list.
If another setup created a retained key meanwhile, a new-device plan refuses
to proceed and requires recovery inspection.

## Validation boundary

Offline tests cover read-only inspection, native approval requests, immutable
plans, expiration/replay, cancellation, owner/current-authority rejection,
recovery, encrypted verification and focused configuration preservation.
OpenClaw 2026.12.13 entry registration is checked in full and tool-discovery
modes using its actual isolated registerTool body and contract normalizers;
the schema-diagnostic/lifecycle adapters are inert test doubles. Its native
approval notifier and sanitized display limits are also checked in isolation.
This is not a live gateway approval, complete plugin loader, or hardware/
audibility test.
The minimum declared OpenClaw 2026.11.10 has source-signature verification
only; testing this path against its actual release package remains open.
