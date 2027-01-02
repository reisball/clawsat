// Conversation settings are per device; the existing followUp option remains
// untouched unless this mode is explicitly enabled.
export function validConversation(value) {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = ["enabled", "maxFollowUps", "idleTimeoutMs", "endDetection", "endPhrases", "useDecisionModel"];
  return Object.keys(value).every(key => keys.includes(key))
    && (value.enabled === undefined || typeof value.enabled === "boolean")
    && (value.useDecisionModel === undefined || typeof value.useDecisionModel === "boolean")
    && (value.maxFollowUps === undefined || value.maxFollowUps === "unlimited"
      || Number.isInteger(value.maxFollowUps) && value.maxFollowUps >= 0 && value.maxFollowUps <= 1000)
    && (value.idleTimeoutMs === undefined
      || Number.isInteger(value.idleTimeoutMs) && value.idleTimeoutMs >= 1000 && value.idleTimeoutMs <= 30000)
    && (value.endDetection === undefined || ["agent", "phrases", "both"].includes(value.endDetection))
    && (value.endPhrases === undefined || Array.isArray(value.endPhrases) && value.endPhrases.length <= 20
      && value.endPhrases.every(phrase => typeof phrase === "string" && phrase.trim().length > 0
        && phrase.length <= 200 && !/[\r\n]/.test(phrase)));
}

export function conversationSettings(value) {
  if (!validConversation(value)) throw new TypeError("Invalid ClawSat conversation settings");
  return {
    enabled: false, maxFollowUps: 3, idleTimeoutMs: 8000, endDetection: "both", endPhrases: [], useDecisionModel: false,
    ...value,
  };
}

function normalized(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, " ").trim();
}

// Match the complete utterance, never a substring such as "thanks" in
// "thanks, and what about tomorrow?". Natural contextual decisions belong
// to the regular agent, not a local keyword classifier.
export function isClosingPhrase(text, settings) {
  return settings.enabled && settings.endDetection !== "agent"
    && settings.endPhrases.some(phrase => normalized(phrase) === normalized(text));
}
