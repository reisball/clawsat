import assert from "node:assert/strict";
import test from "node:test";
import { decideConversation } from "../src/conversation-decisions.mjs";

function fixture(end = 0.95, reply = 0.05) {
  const controller = new AbortController();
  const events = [];
  const answer = { status: "ok", result: { answers: {
    end_conversation: { type: "boolean", probabilityTrue: end },
    reply_required: { type: "boolean", probabilityTrue: reply },
  } } };
  const input = { agentId: "voice-agent", sessionKey: "agent:voice-agent:clawsat:default:direct:fixture", transcript: "Danke.",
    context: [{ role: "assistant", text: "Der Reis braucht fünfzehn Minuten." }], signal: controller.signal,
    onDecision: event => events.push(event), runtime: { decisions: { async evaluate() { return answer; } } } };
  return { input, events, answer, controller };
}

for (const [end, reply, expected] of [
  [0.8, 0.2, { endConversation: true, replyRequired: false }],
  [1, 0, { endConversation: true, replyRequired: false }],
  [0.8, 0.8, { endConversation: true, replyRequired: true }],
  [0.2, 0.8, { endConversation: false, replyRequired: true }],
  [0.7999, 0, undefined], [1, 0.2001, undefined], [0, 0, undefined],
]) {
  test(`fixed probability thresholds preserve end=${end} reply=${reply}`, async () => {
    const fx = fixture(end, reply);
    assert.deepEqual(await decideConversation(fx.input), expected);
  });
}

for (const invalid of [-1, 2, Infinity, NaN, "0.99", null, undefined]) {
  test(`invalid or absent probability is not a decision: ${String(invalid)}`, async () => {
    const fx = fixture();
    fx.answer.result.answers.reply_required.probabilityTrue = invalid;
    assert.equal(await decideConversation(fx.input), undefined);
    assert.equal(fx.events[0].outcome, "fallback");
  });
}

test("question errors and explicit-only V2 replies do not become V1 Boolean decisions", async () => {
  const fx = fixture();
  for (const invalid of [{ type: "error", error: { code: "provider-error" } },
    { type: "boolean", answer: false }, { type: "choice", probabilityTrue: 0.05 }]) {
    fx.answer.result.answers.reply_required = invalid;
    assert.equal(await decideConversation(fx.input), undefined);
  }
});

test("one native call carries the owner, current text and independent questions without provider overrides", async () => {
  const fx = fixture();
  fx.input.runtime.decisions.evaluate = async (batch, options) => {
    assert.deepEqual(batch.state, { utterance: fx.input.transcript, conversation: fx.input.context });
    assert.deepEqual(Object.keys(batch.questions).sort(), ["end_conversation", "reply_required"]);
    assert.equal(options.agentId, "voice-agent");
    assert.equal(options.signal, fx.controller.signal);
    assert.equal(options.timeoutMs, 3000);
    assert.equal(options.rubricVersion, "1");
    assert.equal(options.purpose, "clawsat.conversation");
    assert.equal(options.model, undefined);
    assert.equal(options.provider, undefined);
    options.assertCurrent();
    return fx.answer;
  };
  assert.equal((await decideConversation(fx.input)).endConversation, true);
});

test("native context reader receives only the owning agent and resolved device session", async () => {
  const fx = fixture();
  const expected = fx.input.context;
  delete fx.input.context;
  let reads = 0;
  fx.input.readContext = async input => {
    assert.deepEqual(input, { agentId: fx.input.agentId, sessionKey: fx.input.sessionKey });
    reads++;
    return expected.map(message => ({ ...message, id: "native-id", timestamp: 123, sourceChannel: "clawsat" }));
  };
  fx.input.runtime.decisions.evaluate = async batch => {
    assert.deepEqual(batch.state.conversation, expected, "native record metadata is not evidence");
    return fx.answer;
  };
  assert.equal((await decideConversation(fx.input)).endConversation, true);
  assert.equal(reads, 1);
});

test("Decision evidence keeps at most four native text contributions without altering the current utterance", async () => {
  const fx = fixture();
  fx.input.context = Array.from({ length: 10 }, (_, n) => ({ role: n % 2 ? "assistant" : "user", text: "message " + n }));
  fx.input.runtime.decisions.evaluate = async batch => {
    assert.deepEqual(batch.state.conversation, fx.input.context.slice(-4));
    assert.equal(batch.state.utterance, fx.input.transcript);
    return fx.answer;
  };
  await decideConversation(fx.input);
});

for (const reader of [undefined, async () => undefined, async () => { throw new Error("unavailable session"); }]) {
  test("missing or unavailable native context falls back without classifying an incomplete conversation", async () => {
    const fx = fixture();
    delete fx.input.context;
    fx.input.readContext = reader;
    fx.input.runtime.decisions.evaluate = () => assert.fail("do not evaluate without native context support");
    assert.equal(await decideConversation(fx.input), undefined);
    assert.equal(fx.events[0].outcome, "fallback");
  });
}

test("cancellation during the native context read prevents sending evidence", async () => {
  const fx = fixture();
  delete fx.input.context;
  fx.input.readContext = async () => { fx.controller.abort(); return []; };
  fx.input.runtime.decisions.evaluate = () => assert.fail("cancelled context cannot be sent");
  await assert.rejects(decideConversation(fx.input), { name: "AbortError" });
});

test("concurrent device reads cannot mix their native conversation evidence", async () => {
  const left = fixture(0.95, 0.05), right = fixture(0.05, 0.95);
  const release = Promise.withResolvers();
  for (const [label, fx] of [["left", left], ["right", right]]) {
    delete fx.input.context;
    fx.input.sessionKey = `agent:voice-agent:clawsat:default:direct:${label}`;
    fx.input.readContext = async ({ sessionKey }) => {
      if (label === "left") await release.promise;
      assert.equal(sessionKey, fx.input.sessionKey);
      return [{ role: "assistant", text: label }];
    };
    fx.input.runtime.decisions.evaluate = async batch => {
      assert.equal(batch.state.conversation[0].text, label);
      if (label === "right") release.resolve();
      return fx.answer;
    };
  }
  assert.deepEqual(await Promise.all([decideConversation(left.input), decideConversation(right.input)]), [
    { endConversation: true, replyRequired: false }, { endConversation: false, replyRequired: true },
  ]);
});

test("missing SDK support uses the normal fallback without inference", async () => {
  const fx = fixture();
  delete fx.input.runtime.decisions;
  assert.equal(await decideConversation(fx.input), undefined);
  assert.deepEqual(fx.events, [{ outcome: "fallback", reason: "unsupported-runtime" }]);
});

test("diagnostic failures cannot turn an explicit close into a provider retry or agent dispatch", async () => {
  const fx = fixture();
  fx.input.onDecision = () => { throw new Error("synthetic logger error"); };
  assert.deepEqual(await decideConversation(fx.input), { endConversation: true, replyRequired: false });
});

test("pre-aborted evaluation never calls the SDK", async () => {
  const fx = fixture();
  fx.input.runtime.decisions.evaluate = () => assert.fail("aborted call must not send evidence");
  fx.controller.abort();
  await assert.rejects(decideConversation(fx.input), { name: "AbortError" });
});

test("a non-cooperative Decision result is suppressed after cancellation", async () => {
  const fx = fixture();
  let finish;
  fx.input.runtime.decisions.evaluate = () => new Promise(resolve => { finish = resolve; });
  const task = decideConversation(fx.input);
  fx.controller.abort();
  finish(fx.answer);
  await assert.rejects(task, { name: "AbortError" });
  assert.deepEqual(fx.events, []);
});
