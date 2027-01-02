const pending = new Map();
const NAME = "clawsat_end_conversation";
const promptGuidance = "ClawSat hands-free conversation: the device listens again after your spoken reply unless you call clawsat_end_conversation. When the user closes the conversation after their request has been answered, call this tool before your normal final reply. A brief closing acknowledgement such as \"Danke.\", \"Danke, das war’s.\" or \"Thanks, that is all.\" ends the conversation in that context. Interpret the complete latest message: do not end when it includes another question or request, even if it starts with thanks. After calling the tool, give a short spoken acknowledgement; do not invite another question or offer further tasks. Do not speak control instructions or tool results.";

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
        description: "End this active hands-free voice conversation after the current spoken reply. Use for a closing acknowledgement after an answered request, including a brief Danke or thanks. Do not end for thanks followed by another question or request. Give a short normal spoken acknowledgement after calling this tool.",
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
  }, { name: NAME, workspaceAccess: false, promptGuidance });
}
