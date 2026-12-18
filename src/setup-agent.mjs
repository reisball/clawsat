import { randomUUID } from "node:crypto";
import { lanHost, privateLanHost, normalizeMac, onboardVoicePe, planDevice, SetupError, DEVICE_ID, KEY_MAC } from "./onboarding.mjs";

const NAME = "clawsat_setup";
const TTL = 10 * 60_000;
const ZERO_PSK = Buffer.alloc(32).toString("base64");
const PROJECT = "Nabu Casa.Home Assistant Voice PE";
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
        `Target ${input.host} / ${input.serverName} / reported MAC ${input.mac}; ID ${input.id}; room ${input.location}.`,
        `Playback ${input.playbackHost}:${input.playbackPort}; mode ${mode}; recovery ${recovery ?? "new"}.`,
        "Identity is device-reported, not independently authenticated. Physically identify this Voice PE on your trusted LAN.",
        mode === "legacy" ? "FIRST KEY IN PLAINTEXT: observers or spoofers can learn the key or impersonate the device."
          : mode === "modern" ? "Zero-PSK Noise does not authenticate the bootstrap peer; interception remains possible."
            : "Verify the retained key only; no device key write.",
        recovery === "retry-after-reset" ? "You confirm physically factory-resetting this SAME device and rejoining Wi-Fi. Resend the SAME retained key once."
          : recovery === "retry-provisioning" ? "Recheck first-key support and resend the SAME retained key once, without a reset." : "",
        "Append only after fresh encrypted verification; existing configuration is preserved.",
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
      if (event.params.action === "apply") return { requireApproval: approval(lookup(plans, event.params.planId)) };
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
          let activePlan;
          const assertCurrent = () => {
            signal?.throwIfAborted();
            ctx.assertInvocationCurrent();
            if (activePlan && now() >= activePlan.expires) fail("Setup plan expired; inspect and plan again.");
          };
          assertCurrent();
          try {
            if (args.action === "inspect") {
              if (!lanHost(args.host)) fail("Provide the Voice PE LAN IPv4.");
              if (args.recovery !== undefined && !["verify", "retry-provisioning", "retry-after-reset"].includes(args.recovery)) fail("Invalid recovery choice.");
              let retained, input = { host: args.host };
              if (args.mac || args.id || args.serverName || args.recovery) {
                const mac = normalizeMac(args.mac);
                if (!KEY_MAC.test(mac) || !DEVICE_ID.test(args.id ?? "") || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(args.serverName ?? "")) fail("Recovery requires the original reported MAC, ID and hostname.");
                input = { ...input, mac, id: args.id, serverName: args.serverName };
                retained = await (await store()).loadKey(mac);
                if (!retained || retained.id !== input.id || retained.serverName !== input.serverName) fail("No matching retained key. Do not retry or replace it.");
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
                firmware: { projectVersion: info.projectVersion, esphomeVersion: info.esphomeVersion } };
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
              const planId = retain(plans, plan);
              return result({ planId, input, mode: plan.mode, recovery: plan.recovery, approval: approval(plan).description });
            }
            const plan = lookup(plans, args.planId);
            if (plan.owner !== owner) fail("Plan in this owner conversation first.");
            // Native before_tool_call approval gates execution. No plugin approval token.
            // Consume before waiting for a lock so parallel/replayed calls fail closed.
            activePlan = plan;
            plans.delete(args.planId);
            const keys = await store();
            assertCurrent();
            const status = await keys.withKeyLock(plan.input.mac, async () => {
              assertCurrent();
              const retained = await keys.loadKey(plan.input.mac);
              if (plan.mode !== "resume" && !plan.recovery && retained) fail("A retained key appeared; inspect verify-only recovery instead.");
              if ((plan.mode === "resume" || plan.recovery) && !retained) fail("The retained key disappeared. Stop recovery.");
              return onboardVoicePe(plan.input, {
                ...keys, makeClient: clientFactory,
                readConfig, assertCurrent,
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
            if (error instanceof SetupError) throw error;
            throw new SetupError("ClawSat setup stopped. Configuration may be unchanged; check the device list. Retained keys must not be deleted or resent automatically.");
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
