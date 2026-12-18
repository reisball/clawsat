import { createHash, randomUUID } from "node:crypto";
import { lanHost, privateLanHost, normalizeMac, onboardVoicePe, planDevice, SetupError, DEVICE_ID, KEY_MAC } from "./onboarding.mjs";

const NAME = "clawsat_setup";
const TTL = 10 * 60_000;
const ZERO_PSK = Buffer.alloc(32).toString("base64");
const PROJECT = "Nabu Casa.Home Assistant Voice PE";
const VERSION_TOKEN = /^[0-9A-Za-z.+-]{1,32}$/;
const CREDENTIAL_CHANGED = "The inspected recovery credential changed. Run a fresh inspect and obtain new approval; no device key was sent.";
// Private plan binding only: never return or log either the record or digest.
function credentialFingerprint(record) {
  return createHash("sha256").update(JSON.stringify([record.key, record.id, record.serverName])).digest("hex");
}
// The gateway escapes these invisible characters before applying its 512-codepoint
// warning limit. That renderer is not publicly exported by the SDK. Keep this
// narrow display-length adapter aligned by the installed-SDK regression test.
const APPROVAL_ESCAPED = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\u115F\u1160\u3164\uFFA0]/u;
function approvalDisplayLength(text) {
  let length = 0;
  for (const char of text)
    length += APPROVAL_ESCAPED.test(char) ? 4 + char.codePointAt(0).toString(16).length : 1;
  return length;
}
const result = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const fail = (message) => { throw new SetupError(message); };
const fields = {
  action: { type: "string", enum: ["inspect", "plan", "apply"] },
  host: { type: "string" }, inspectionId: { type: "string" }, planId: { type: "string" },
  id: { type: "string" }, location: { type: "string" }, playbackHost: { type: "string" },
  playbackPort: { type: "integer" }, mac: { type: "string" }, serverName: { type: "string" },
  recovery: { type: "string", enum: ["verify", "retry-provisioning", "retry-after-reset"] },
  physicalResetConfirmed: { type: "boolean" },
};
function argsFor(args) {
  const allowed = {
    inspect: ["action", "host", "id", "mac", "serverName", "recovery"],
    plan: ["action", "inspectionId", "id", "location", "playbackHost", "playbackPort", "physicalResetConfirmed"],
    apply: ["action", "planId"],
  }[args?.action];
  if (!allowed || Object.keys(args).some((key) => !allowed.includes(key))) fail("Unexpected setup arguments.");
}

// Dependency injection is for offline tests; production uses the packaged client
// and public SDK config/key adapters. No keys are accepted in tool arguments.
export function registerSetupAgent(api, deps = {}) {
  const inspections = new Map(), plans = new Map();
  const now = deps.now ?? Date.now;
  let Client;
  const makeClient = deps.makeClient ?? (async (opts) => {
    ({ EspHomeClient: Client } = await import("../dist/onboarding-sdk/index.js"));
    return new Client(opts);
  });
  const readConfig = deps.readConfig ?? (async () => {
    const { readConfigFileSnapshotForWrite } = await import("openclaw/plugin-sdk/config-mutation");
    const { snapshot } = await readConfigFileSnapshotForWrite();
    if (!snapshot.exists || !snapshot.valid) fail("Fix this profile's configuration first.");
    return snapshot.sourceConfig;
  });
  const store = deps.store ?? (async () => {
    const { managedKeyStore } = await import("./managed-key.mjs");
    return managedKeyStore();
  });
  function lookup(map, id) {
    for (const [key, value] of map) if (now() >= value.expires) map.delete(key);
    const value = map.get(id);
    if (!value) fail("Unknown, expired or consumed setup plan. Inspect and plan again.");
    return value;
  }
  function retain(map, value) {
    // Bound ephemeral discovery state; eviction is fail-closed, never approval.
    if (map.size >= 128) map.delete(map.keys().next().value);
    const id = randomUUID();
    map.set(id, { ...value, expires: now() + TTL });
    return id;
  }
  function approval(plan) {
    const { input, mode, recovery } = plan;
    return {
      title: "ClawSat: approve this device and configuration",
      description: [
        mode === "legacy" ? "legacy PLAINTEXT key: LAN spies/spoofers can steal key."
          : mode === "modern" ? `modern: ${recovery ? "send SAME" : "generate/send"} key; unauthenticated zero-PSK peer.`
            : "Verify only; no key write.",
        "Append config; enable channel if unset.",
        recovery === "retry-after-reset" ? "RESET confirmed; SAME key once."
          : recovery === "retry-provisioning" ? "Provisioning retry; SAME key once." : "",
        `IP ${input.host}; name ${input.serverName}; MAC ${input.mac}; ID ${input.id}; Room ${JSON.stringify(input.location)}; audio ${input.playbackHost}:${input.playbackPort}.`,
        "Reported identity.",
      ].filter(Boolean).join(" "),
      severity: mode === "resume" ? "warning" : "critical",
      allowedDecisions: ["allow-once", "deny"],
    };
  }
  api.on("before_tool_call", (event, ctx) => {
    if (event.toolName !== NAME) return;
    if (ctx.requester?.senderIsOwner !== true) return { block: true, blockReason: "Owner required." };
    try {
      argsFor(event.params);
      if (event.params.action === "apply") {
        const plan = lookup(plans, event.params.planId);
        // Bind before exposing target details or replacing a pending resolution.
        if (typeof ctx.sessionKey !== "string" || !ctx.sessionKey
            || typeof ctx.requester?.senderId !== "string" || !ctx.requester.senderId
            || plan.owner !== JSON.stringify([ctx.sessionKey, ctx.requester.senderId]))
          fail("Setup plan belongs to another owner conversation.");
        // Only resolution of THIS native prompt admits apply. A different hook's
        // earlier approval must not stand in for the target/plaintext/reset consent.
        const resolution = { callId: event.toolCallId ?? ctx.toolCallId };
        plan.resolution = resolution;
        return { requireApproval: {
          ...approval(plan),
          onResolution(decision) {
            if (plans.get(event.params.planId) === plan && plan.resolution === resolution)
              resolution.decision = decision;
          },
        } };
      }
    } catch { return { block: true, blockReason: "Invalid or expired setup plan. Inspect and plan again." }; }
  }, { matcher: [NAME] });

  api.registerTool({
    contextVersion: 2,
    create(ctx) {
      if (ctx.senderIsOwner !== true) return null;
      const owner = JSON.stringify([ctx.sessionKey, ctx.requesterSenderId]);
      return {
        name: NAME, label: "ClawSat Voice PE setup",
        description: "Owner-only Voice PE onboarding: inspect an IP read-only, plan with room/playback settings, then apply the immutable plan through native target-specific approval. Never supply or return keys. Recovery verify is default with a retained key; reset retry requires physical confirmation. Ask for a real spoken/heard test after success.",
        parameters: { type: "object", properties: fields, required: ["action"], additionalProperties: false },
        async execute(_callId, args, signal) {
          argsFor(args);
          let deviceWriteAdmitted = false, recoveryCredentialChanged = false;
          const assertCurrent = () => {
            signal?.throwIfAborted();
            ctx.assertInvocationCurrent();
          };
          assertCurrent();
          try {
            if (args.action === "inspect") {
              if (!lanHost(args.host)) fail("Provide the Voice PE LAN IPv4.");
              if (args.recovery !== undefined && !["verify", "retry-provisioning", "retry-after-reset"].includes(args.recovery)) fail("Invalid recovery choice.");
              let retained, inspectedFingerprint, input = { host: args.host };
              if (args.mac || args.id || args.serverName || args.recovery) {
                const mac = normalizeMac(args.mac);
                if (!KEY_MAC.test(mac) || !DEVICE_ID.test(args.id ?? "") || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(args.serverName ?? "")) fail("Recovery requires the original reported MAC, ID and hostname.");
                input = { ...input, mac, id: args.id, serverName: args.serverName };
                retained = await (await store()).loadKey(mac);
                if (!retained || retained.id !== input.id || retained.serverName !== input.serverName) fail("No matching retained key. Do not retry or replace it.");
                inspectedFingerprint = credentialFingerprint(retained);
              }
              const recovery = retained ? args.recovery ?? "verify" : undefined;
              let mode = recovery === "verify" ? "resume" : "modern";
              const probe = async (psk) => {
                const client = await makeClient({ host: input.host, serverName: input.serverName, port: 6053, psk,
                  reconnect: false, connectTimeoutMs: 8000, clientId: "ClawSat Inspection",
                  logger: { debug() {}, error() {}, info() {}, warn() {} } });
                try {
                  assertCurrent();
                  await client.connect({ signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) });
                  const info = client.deviceInfo();
                  if (client.isEncrypted !== (psk !== null) || info?.projectName !== PROJECT
                    || !client.capabilities().voiceAssistant.apiAudio || info.usesPassword === true
                    || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(info.name ?? "") || !KEY_MAC.test(normalizeMac(info.macAddress))) fail("Unsupported Voice PE identity or API audio.");
                  if (retained && (info.name !== input.serverName || normalizeMac(info.macAddress) !== input.mac)) fail("Recovery identity changed.");
                  return info;
                } finally { client.disconnect(); }
              };
              let info;
              try { info = await probe(mode === "resume" ? retained.key : ZERO_PSK); }
              catch (error) {
                // A failed/uncertain encrypted handshake is NOT permission to downgrade.
                // Only an explicit plaintext protocol indicator permits read-only legacy inspection.
                if (mode !== "modern" || error.code !== "PEER_PLAINTEXT_DURING_NOISE") throw error;
                if (!privateLanHost(input.host)) fail("Legacy inspection requires a private LAN address.");
                mode = "legacy"; info = await probe(null);
              }
              if (mode === "modern" && info.apiEncryptionProvisionable !== true) fail("No explicit modern provisioning support. No fallback attempted.");
              if (mode === "legacy" && (info.projectVersion !== "26.4.0" || info.esphomeVersion !== "2026.3.2" || info.apiEncryptionSupported !== true)) fail("Unsupported legacy first-key firmware.");
              const value = { owner, input: { ...input, serverName: info.name, mac: normalizeMac(info.macAddress) }, mode, recovery,
                credentialFingerprint: inspectedFingerprint,
                firmware: Object.fromEntries(["projectVersion", "esphomeVersion"]
                  .filter((field) => typeof info[field] === "string" && VERSION_TOKEN.test(info[field]))
                  .map((field) => [field, info[field]])) };
              const inspectionId = retain(inspections, value);
              return result({ inspectionId, host: input.host, serverName: info.name, mac: value.input.mac,
                mode, recovery, ...value.firmware, identityTrust: "device-reported",
                next: "Explain target and mode; physically identify it. Ask room and only missing gateway playback settings, then plan." });
            }
            if (args.action === "plan") {
              const inspection = lookup(inspections, args.inspectionId);
              if (inspection.owner !== owner) fail("Inspect in this owner conversation first.");
              if (inspection.recovery === "retry-after-reset" && args.physicalResetConfirmed !== true) fail("Explicit physical-reset confirmation required.");
              if (inspection.input.id && args.id && inspection.input.id !== args.id) fail("Retained ID cannot change.");
              const cfg = await readConfig(), account = cfg.channels?.clawsat ?? {};
              const input = { ...inspection.input, id: inspection.input.id ?? args.id ?? inspection.input.serverName.toLowerCase().slice(0, 40),
                location: args.location, playbackHost: account.playbackHost ?? args.playbackHost,
                playbackPort: account.playbackPort ?? args.playbackPort ?? 8744 };
              planDevice(cfg, input);
              const plan = { ...inspection, input };
              const description = approval(plan).description;
              if (approvalDisplayLength(description) > 512)
                fail("Room text exceeds the native approval display limit. Shorten it or replace unusual spaces, then plan again.");
              const planId = retain(plans, plan);
              return result({ planId, input, mode: plan.mode, recovery: plan.recovery, approval: description });
            }
            const plan = lookup(plans, args.planId);
            if (plan.owner !== owner) fail("Plan in this owner conversation first.");
            const resolution = plan.resolution;
            plan.resolution = undefined;
            if (resolution?.decision !== "allow-once" || (resolution.callId && resolution.callId !== _callId))
              fail("This setup invocation requires its own resolved native approval.");
            // Expiry is enforced by lookup at admission only. Once admitted, keep
            // authority/cancellation guards, not an arbitrary mid-send TTL cutoff.
            // Consume before waiting for a lock so parallel/replayed calls fail closed.
            plans.delete(args.planId);
            const keys = await store();
            assertCurrent();
            const status = await keys.withKeyLock(plan.input.mac, async () => {
              assertCurrent();
              const inspectedFingerprint = plan.credentialFingerprint;
              const loadBoundKey = async (mac) => {
                const current = await keys.loadKey(mac);
                if (inspectedFingerprint && (!current || credentialFingerprint(current) !== inspectedFingerprint)) {
                  recoveryCredentialChanged = true;
                  fail(CREDENTIAL_CHANGED);
                }
                return current;
              };
              const retained = await loadBoundKey(plan.input.mac);
              if (plan.mode !== "resume" && !plan.recovery && retained) fail("A retained key appeared; inspect verify-only recovery instead.");
              if ((plan.mode === "resume" || plan.recovery) && !retained) fail("The retained key disappeared. Stop recovery.");
              return onboardVoicePe(plan.input, {
                ...keys, makeClient: clientFactory, loadKey: loadBoundKey,
                async ensureKeyDurable(mac) {
                  await keys.ensureKeyDurable(mac);
                  // The core calls this under the lock after its fresh probe and
                  // immediately before its final authority guard and send/verify.
                  if (inspectedFingerprint) await loadBoundKey(mac);
                },
                readConfig, assertCurrent, signal,
                onProgress(progress) {
                  if (progress.device === "key-uncertain") deviceWriteAdmitted = true;
                },
                retryAfterReset: plan.recovery === "retry-after-reset",
                retryProvisioning: plan.recovery === "retry-provisioning",
                chooseMode: async () => plan.mode,
                confirm: async () => { assertCurrent(); return true; },
                append: (value) => api.runtime.config.mutateConfigFile({
                  base: "source", afterWrite: { mode: "auto" }, writeOptions: { assertCurrent },
                  mutate(draft) {
                    const account = planDevice(draft, value);
                    draft.channels ??= {};
                    draft.channels.clawsat = account;
                  },
                }),
              });
            });
            return result({ ...status, next: "Check channel activation. Ask the person to speak a short question and confirm they heard this Voice PE reply; audibility is unverified." });
          } catch (error) {
            // Never forward SDK/provider errors, which may contain credential material.
            // The core retains diagnostic causes for trusted front ends. Agent
            // errors expose only its curated message, never nested SDK causes.
            if (recoveryCredentialChanged) throw new SetupError(CREDENTIAL_CHANGED);
            if (error instanceof SetupError) throw new SetupError(error.message);
            if (deviceWriteAdmitted) throw new SetupError(
              "ClawSat setup stopped after a key-write attempt. The device may hold the key. Check the current device list; if absent, use verify-only recovery with the retained key. Do not resend or delete it automatically.");
            if (error?.code === "file_lock_timeout" || error?.code === "file_lock_stale")
              throw new SetupError("Another setup owns the key lock or its lock needs operator attention. No second setup was started.");
            throw new SetupError("ClawSat setup stopped before any device key-write attempt. Check this profile's configuration and protected key permissions. Keep retained keys; do not resend automatically.");
          }
        },
      };
    },
  }, { name: NAME, workspaceAccess: false });

  const clientFactory = deps.makeClient ?? ((opts) => {
    if (!Client) fail("Onboarding SDK is not ready. Inspect again.");
    return new Client(opts);
  });
}
