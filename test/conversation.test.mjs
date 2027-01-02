import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { conversationSettings, validConversation, isClosingPhrase } from "../src/conversation.mjs";

test("conversation mode is opt-in with bounded quiet time and optional phrases", () => {
  assert.deepEqual(conversationSettings(), {
    enabled: false, maxFollowUps: 3, idleTimeoutMs: 3000, endDetection: "both", endPhrases: [], useDecisionModel: false,
  });
  assert.equal(conversationSettings({ enabled: true, maxFollowUps: "unlimited" }).maxFollowUps, "unlimited");
  assert.equal(conversationSettings({ enabled: true }).idleTimeoutMs, 3000);
  const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
  assert.equal(manifest.channelConfigs.clawsat.schema.properties.devices.items.properties.conversation.properties.idleTimeoutMs.default, 3000);
  for (const idleTimeoutMs of [1000, 5000, 30000]) {
    assert.equal(conversationSettings({ enabled: true, idleTimeoutMs }).idleTimeoutMs, idleTimeoutMs);
  }
  assert.equal(validConversation({ maxFollowUps: 0 }), true);
});

test("rejects malformed or silently ignored conversation settings", () => {
  for (const value of [null, [], true, { enabled: "yes" }, { maxFollowUps: -1 }, { maxFollowUps: 1.5 },
    { maxFollowUps: Infinity }, { maxFollowUps: "forever" }, { idleTimeoutMs: 999 },
    { idleTimeoutMs: 30001 }, { endDetection: "keywords" }, { endPhrases: [""] },
    { endPhrases: ["  "] }, { endPhrases: ["two\nlines"] }, { endPhrases: "done" }, { useDecisionModel: "yes" }, { useDecisionModel: {} }, { typo: true }]) {
    assert.equal(validConversation(value), false, JSON.stringify(value));
    assert.throws(() => conversationSettings(value), /conversation settings/);
  }
});

test("configured closing phrases match only a complete utterance, normalized for case and punctuation", () => {
  const mode = conversationSettings({ enabled: true, endPhrases: ["Danke, das war's", "Gute Nacht"] });
  assert.equal(isClosingPhrase(" DANKE, DAS WAR'S! ", mode), true);
  assert.equal(isClosingPhrase("Gute Nacht.", mode), true);
  assert.equal(isClosingPhrase("Danke, das war's, und wie wird morgen das Wetter?", mode), false);
  assert.equal(isClosingPhrase("Sag mir, wie man Gute Nacht übersetzt", mode), false);
  assert.equal(isClosingPhrase("Danke", mode), false, "no hard-coded goodbye word");
  assert.equal(isClosingPhrase("Gute Nacht", { ...mode, enabled: false }), false);
  assert.equal(isClosingPhrase("Gute Nacht", { ...mode, endDetection: "agent" }), false);
});
