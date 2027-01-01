const pending = new Map();
const NAME = "clawsat_end_conversation";

// Only the in-flight dispatch can expose a decision. A factory captures that
// exact scope, never a later turn looked up at execute-time.
export async function withConversationDecision({ sessionKey, runId, signal }, dispatch) {
  if (pending.has(sessionKey)) throw new Error("ClawSat conversation dispatch is already active");
  if (typeof runId !== "string" || !runId) throw new TypeError("Expected an agent run ID");
  const scope = { signal, runId, ended: false };
  pending.set(sessionKey, scope);
  try {
    const value = await dispatch();
    signal?.throwIfAborted();
    return { value, endConversation: scope.ended };
  } finally {
    if (pending.get(sessionKey) === scope) pending.delete(sessionKey);
  }
}

export function registerConversationAgent(api) {
  api.registerTool({
    contextVersion: 2,
    create(ctx) {
      const scope = pending.get(ctx.sessionKey);
      if (!scope || ctx.runId !== scope.runId || ctx.messageChannel !== "clawsat") return null;
      return {
        name: NAME, label: "End ClawSat conversation",
        description: "End this active hands-free voice conversation after the current spoken reply. Use only when the user's latest message clearly finishes the conversation (for example: thanks, that is all). Do not end for thanks followed by another question. Give a normal final spoken reply after calling this tool.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute(_callId, args, signal) {
          signal?.throwIfAborted();
          scope.signal?.throwIfAborted();
          ctx.assertInvocationCurrent();
          if (pending.get(ctx.sessionKey) !== scope) throw new Error("ClawSat voice turn has ended");
          if (!args || Object.keys(args).length) throw new TypeError("No conversation arguments expected");
          scope.ended = true;
          return {
            content: [{ type: "text", text: "The current reply will finish, then the device returns to wake-word standby." }],
            details: { endConversation: true },
          };
        },
      };
    },
  }, { name: NAME, workspaceAccess: false });
}
