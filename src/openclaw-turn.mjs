import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationSettings, isClosingPhrase } from "./conversation.mjs";
import { withConversationDecision } from "./conversation-agent.mjs";
import { decideConversation } from "./conversation-decisions.mjs";
import { runVoiceTurn } from "./turn.mjs";

export const channel = "clawsat";
const maxReplyChars = 8_000;
const maxSpeechBytes = 8 * 1024 * 1024;

const isId = (value) => typeof value === "string" && value.length > 0 && value.trim() === value;

// Consume only the host's direct-voice envelope fields. Never reuse a finalized
// inbound payload: it may carry command, session-recording or media metadata.
function voiceEnvelope(context, route) {
  const expected = {
    SessionKey: route.sessionKey, AgentId: route.agentId, AccountId: route.accountId,
    Provider: channel, Surface: channel, OriginatingChannel: channel, ChatType: "direct",
  };
  if (context?.SessionKey !== route.sessionKey ||
      Object.entries(expected).some(([key, value]) => context[key] !== undefined && context[key] !== value)) {
    throw new TypeError("Expected a resolved account, route and turn context");
  }
  for (const key of ["From", "To", "OriginatingTo", "SenderId", "SenderName", "MessageSid"]) {
    if (isId(context[key])) expected[key] = context[key];
  }
  if (Number.isFinite(context.Timestamp)) expected.Timestamp = context.Timestamp;
  return expected;
}

async function withAbortPrecedence(operation, signal) {
  signal?.throwIfAborted();
  try {
    const value = await operation();
    signal?.throwIfAborted();
    return value;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

function isEmptyCapture(decision) {
  if (decision?.outcome !== "skipped") return false;
  return decision.attachmentProcessing?.[0] === "completed" ||
    decision.attachments?.find(({ attachmentIndex }) => attachmentIndex === 0)?.attempts
      ?.some(({ outcome, reason }) => outcome === "skipped" && reason?.startsWith("tooSmall:"));
}

// Call only after transport admission. Route and context must come from
// the host, never from the satellite. The host owns the speech configuration.
export async function runOpenClawVoiceTurn({
  api, synthesizeSpeech, readAgentRunTerminalOutcome, accountId, route, ctxPayload, pcm, signal, onTranscript, voicePrompt, location, conversation, conversationContext, readConversationContext, onDecision,
}) {
  const resolvedRoute = route && { ...route };
  if (!isId(accountId) || !isId(resolvedRoute?.agentId) || !isId(resolvedRoute?.sessionKey) ||
      resolvedRoute.channel !== channel || resolvedRoute.accountId !== accountId ||
      !resolvedRoute.sessionKey.startsWith(`agent:${resolvedRoute.agentId}:`)) {
    throw new TypeError("Expected a resolved account, route and turn context");
  }
  const envelope = voiceEnvelope(ctxPayload, resolvedRoute);
  const { agentId, sessionKey } = resolvedRoute;
  const { config: cfg, runtime } = api;
  const assertCurrent = () => signal?.throwIfAborted();
  const mode = conversationSettings(conversation);
  let endConversation = false;
  let suppressedReply = false;
  const room = location?.trim();
  const voiceContext = [
    voicePrompt?.trim(),
    room ? "Diese Sprachanfrage wurde an einem Voice PE an folgendem Standort aufgenommen: " + JSON.stringify(room) + "." : "",
  ].filter(Boolean).join("\n");
  let speechFormat;
  let fileExtension;
  let replyText;
  const result = await runVoiceTurn({
    pcm, signal, sessionKey,
    async transcribe(wav) {
      const dir = await mkdtemp(join(tmpdir(), "clawsat-"));
      const filePath = join(dir, "input.wav");
      try {
        await withAbortPrecedence(() => writeFile(filePath, wav, { flag: "wx", mode: 0o600, signal }), signal);
        const result = await withAbortPrecedence(() => runtime.mediaUnderstanding.transcribeAudioFile({
          cfg, filePath, mime: "audio/wav", timeoutMs: 30_000, agentId,
          scopeContext: { sessionKey, channel, chatType: "direct" },
        }, { signal, assertCurrent }), signal);
        if (typeof result?.text === "string" && result.text.trim()) return result.text;
        if (isEmptyCapture(result?.decision)) return "";
        throw new Error("OpenClaw transcription returned no usable result");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async reply(transcript) {
      assertCurrent();
      onTranscript?.(transcript);
      endConversation = isClosingPhrase(transcript, mode);
      if (mode.enabled && mode.useDecisionModel) {
        const decision = await decideConversation({ runtime, agentId, sessionKey, transcript,
          context: conversationContext, readContext: readConversationContext, signal, onDecision });
        endConversation ||= decision?.endConversation === true;
        if (decision?.replyRequired === false) {
          suppressedReply = true;
          return "";
        }
      }
      const parts = [];
      let size = 0;
      let failed = false;
      const runId = mode.enabled && mode.endDetection !== "phrases" ? randomUUID() : undefined;
      const dispatch = () => withAbortPrecedence(() => runtime.channel.inbound.dispatch({
        cfg, channel, accountId, route: resolvedRoute,
        ctxPayload: {
          ...envelope,
          ...(voiceContext ? { GroupSystemPrompt: voiceContext } : {}),
          Body: transcript, BodyForAgent: transcript, RawBody: transcript,
          agentText: transcript, rawText: transcript, Transcript: transcript,
          CommandInterpretationSuppressed: true, CommandAuthorized: false,
        },
        assertAuthority: assertCurrent,
        replyOptions: {
          ...(runId ? { runId } : {}),
          abortSignal: signal,
          // Hosts including 2026.12.13 and .16 also report "aborted". Only completion is success;
          // retain any prior non-success across later callback notifications.
          onAgentRunTerminalOutcome(outcome) { if (outcome !== "completed") failed = true; },
        },
        delivery: {
          onError() { failed = true; },
          async deliver(payload, info) {
            if (payload.isError) failed = true;
            if (!signal?.aborted && !failed && info.kind === "final" &&
                !payload.isReasoning && !payload.isCommentary && !payload.isStatusNotice &&
                !payload.isCompactionNotice && typeof payload.text === "string") {
              const part = payload.text.trim();
              if (part) {
                size += part.length + (parts.length ? 1 : 0);
                if (size <= maxReplyChars) parts.push(part);
              }
            }
            // Channel transform, not speaker delivery. Playback happens later.
            return { visibleReplySent: false, suppression: { reason: "channel_transform" } };
          },
        },
      }), signal);
      let result;
      if (mode.enabled && mode.endDetection !== "phrases") {
        const decision = await withConversationDecision({ sessionKey, runId, signal }, dispatch);
        result = decision.value;
        endConversation ||= decision.endConversation;
      } else result = await dispatch();
      // The public reader also sees recovery failures that do not notify the callback.
      const settledOutcome = readAgentRunTerminalOutcome(result?.dispatchResult);
      if (settledOutcome !== undefined && settledOutcome !== "completed") failed = true;
      if (failed || !result?.dispatched || result.admission?.kind !== "dispatch") {
        throw new Error("OpenClaw reply dispatch failed");
      }
      if (size > maxReplyChars) throw new RangeError("OpenClaw reply exceeds speech limit");
      return parts.join("\n");
    },
    async synthesize(text) {
      replyText = text;
      // Buffered SDK synthesis exposes provider timeouts, not a caller signal.
      // Await real settlement; abort precedence suppresses any late audio.
      const clip = await withAbortPrecedence(() => synthesizeSpeech({ cfg, text, channel, accountId, agentId }), signal);
      if (!clip?.success || typeof clip.outputFormat !== "string" ||
          !/^[a-z\d][a-z\d._-]{0,63}$/i.test(clip.outputFormat) ||
          typeof clip.fileExtension !== "string" || !/^\.[a-z\d]{1,10}$/i.test(clip.fileExtension) ||
          !Buffer.isBuffer(clip.audioBuffer) || !clip.audioBuffer.length ||
          clip.audioBuffer.length > maxSpeechBytes) {
        throw new Error("OpenClaw returned invalid or oversized speech");
      }
      speechFormat = clip.outputFormat;
      fileExtension = clip.fileExtension;
      return clip.audioBuffer;
    },
  });
  if (suppressedReply && result.kind === "empty-reply") return { kind: "conversation-ended" };
  return result.kind === "audio" ? { ...result, speechFormat, fileExtension, replyText, ...(mode.enabled ? { endConversation } : {}) } : result;
}
