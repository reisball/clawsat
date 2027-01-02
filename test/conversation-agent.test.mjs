import assert from "node:assert/strict";
import test from "node:test";
import { registerConversationAgent, withConversationDecision } from "../src/conversation-agent.mjs";

function fixture(sessionKey = "agent:sample:clawsat:default:direct:voice") {
  let factory;
  let options;
  registerConversationAgent({ registerTool(value, opts) {
    factory = value;
    options = opts;
    assert.equal(opts.workspaceAccess, false);
    assert.equal(opts.name, "clawsat_end_conversation");
  } });
  const ctx = { sessionKey, runId: "fixture-run", messageChannel: "clawsat", assertInvocationCurrent() {} };
  return { ctx, options, create: (override = {}) => factory.create({ ...ctx, ...override }) };
}

test("native tool guidance distinguishes closing thanks from a new request", () => {
  const { options } = fixture();
  assert.equal(typeof options.promptGuidance, "string");
  assert.match(options.promptGuidance, /clawsat_end_conversation/);
  assert.match(options.promptGuidance, /Danke/);
  assert.match(options.promptGuidance, /another question or request/);
  assert.match(options.promptGuidance, /do not invite/i);
});

test("conversation tool is absent outside an active ClawSat dispatch", async () => {
  const fx = fixture();
  assert.equal(fx.create(), null);
  const decision = await withConversationDecision(fx.ctx, async () => {
    assert.equal(fx.create({ messageChannel: "fluxer" }), null);
    assert.equal(fx.create({ runId: "another-run" }), null);
    assert.equal(fx.create({ runId: undefined }), null);
    assert.equal(fx.create({ sessionKey: "another" }), null);
    return "answer";
  });
  assert.deepEqual(decision, { value: "answer", endConversation: false });
  assert.equal(fx.create(), null);
});

test("current agent decision is structured and does not replace the spoken answer", async () => {
  const fx = fixture();
  const decision = await withConversationDecision(fx.ctx, async () => {
    const tool = fx.create();
    const result = await tool.execute("call", {});
    assert.deepEqual(result.details, { endConversation: true });
    return "Goodbye";
  });
  assert.deepEqual(decision, { value: "Goodbye", endConversation: true });
});

test("a retained tool cannot end a subsequent turn in the same session", async () => {
  const fx = fixture();
  let old;
  await withConversationDecision(fx.ctx, () => { old = fx.create(); });
  const next = await withConversationDecision(fx.ctx, async () => {
    await assert.rejects(old.execute("stale", {}), /turn has ended/);
    return "new answer";
  });
  assert.equal(next.endConversation, false);
});

test("parallel device decisions remain independent", async () => {
  const a = fixture("device-a"), b = fixture("device-b");
  const [first, second] = await Promise.all([
    withConversationDecision(a.ctx, async () => { await a.create().execute("a", {}); }),
    withConversationDecision(b.ctx, async () => { await Promise.resolve(); }),
  ]);
  assert.equal(first.endConversation, true);
  assert.equal(second.endConversation, false);
});

test("cancelled or stale host invocation cannot set the decision", async () => {
  const fx = fixture();
  const controller = new AbortController();
  await assert.rejects(withConversationDecision({ ...fx.ctx, signal: controller.signal }, async () => {
    const tool = fx.create();
    controller.abort();
    await assert.rejects(tool.execute("abort", {}), { name: "AbortError" });
  }), { name: "AbortError" });
  assert.equal(fx.create(), null);
  const decision = await withConversationDecision(fx.ctx, async () => {
    const tool = fx.create({ assertInvocationCurrent() { throw new Error("host turn closed"); } });
    await assert.rejects(tool.execute("closed", {}), /host turn closed/);
    await assert.rejects(fx.create().execute("bad", { sessionKey: "other" }), /No conversation arguments/);
  });
  assert.equal(decision.endConversation, false);
});

test("dispatch failure releases the scope; duplicate session admission is not accepted", async () => {
  const fx = fixture();
  await assert.rejects(withConversationDecision(fx.ctx, async () => {
    await assert.rejects(withConversationDecision(fx.ctx, async () => {}), /already active/);
    throw new Error("dispatch failed");
  }), /dispatch failed/);
  assert.equal(fx.create(), null);
  assert.equal((await withConversationDecision(fx.ctx, () => "retry")).value, "retry");
});
