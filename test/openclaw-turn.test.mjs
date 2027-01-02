import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import { runOpenClawVoiceTurn } from "../src/openclaw-turn.mjs";

function fixture() {
  const cfg = {};
  const route = { agentId: "test", channel: "clawsat", accountId: "lab", sessionKey: "agent:test:clawsat:direct:device" };
  const ctxPayload = { SessionKey: route.sessionKey, CommandAuthorized: true };
  const pcm = Buffer.from([1, 0, 2, 0]);
  let file;
  const calls = [];
  const api = { config: cfg, runtime: {
    mediaUnderstanding: {
      async transcribeAudioFile(input) {
        assert.equal(input.cfg, cfg);
        assert.equal(input.mime, "audio/wav");
        assert.equal(input.agentId, "test");
        assert.deepEqual(input.scopeContext, { sessionKey: route.sessionKey, channel: "clawsat", chatType: "direct" });
        file = input.filePath;
        const info = await stat(file);
        assert.ok(info.isFile());
        if (process.platform !== "win32") assert.equal(info.mode & 0o777, 0o600);
        const wav = await readFile(file);
        assert.equal(wav.toString("ascii", 0, 4), "RIFF");
        assert.deepEqual(wav.subarray(44), pcm);
        calls.push("stt");
        return { text: "sample input" };
      },
    },
    channel: { inbound: {
      async dispatch(input) {
        assert.equal(input.cfg, cfg);
        assert.deepEqual(input.route, route);
        assert.equal(input.channel, "clawsat");
        assert.equal(input.ctxPayload.BodyForAgent, "sample input");
        assert.equal(input.ctxPayload.CommandAuthorized, false);
        calls.push("dispatch");
        await input.delivery.deliver({ text: "not spoken" }, { kind: "tool" });
        assert.deepEqual(await input.delivery.deliver({ text: "sample reply" }, { kind: "final" }),
          { visibleReplySent: false, suppression: { reason: "channel_transform" } });
        return { dispatched: true, admission: { kind: "dispatch" } };
      },
    } },
  } };
  async function synthesizeSpeech(input) {
    assert.deepEqual(input, { cfg, text: "sample reply", channel: "clawsat", accountId: "lab", agentId: "test" });
    calls.push("tts");
    return { success: true, outputFormat: "mp3", fileExtension: ".mp3", audioBuffer: Buffer.from("bytes") };
  }
  return { params: { api, accountId: "lab", route, ctxPayload, pcm, synthesizeSpeech, readAgentRunTerminalOutcome: result => result?.fixtureOutcome },
    calls, get file() { return file; } };
}

test("passes WAV, resolved route and final reply through host adapters without claiming speaker playback", async () => {
  const fx = fixture();
  const result = await runOpenClawVoiceTurn(fx.params);
  assert.deepEqual(fx.calls, ["stt", "dispatch", "tts"]);
  assert.deepEqual(result, { kind: "audio", audio: Buffer.from("bytes"),
    speechFormat: "mp3", fileExtension: ".mp3", replyText: "sample reply" });
  await assert.rejects(stat(fx.file), { code: "ENOENT" });
});

test("rejects route/context mismatch without calling the host", async () => {
  const fx = fixture();
  fx.params.ctxPayload.SessionKey = "other";
  await assert.rejects(runOpenClawVoiceTurn(fx.params), /resolved account/);
  assert.deepEqual(fx.calls, []);
});

test("cleans up input and never dispatches after STT cancellation", async () => {
  const fx = fixture();
  const controller = new AbortController();
  fx.params.signal = controller.signal;
  const stt = fx.params.api.runtime.mediaUnderstanding;
  const original = stt.transcribeAudioFile;
  stt.transcribeAudioFile = async (input) => {
    const result = await original(input);
    controller.abort();
    return result;
  };
  await assert.rejects(runOpenClawVoiceTurn(fx.params), { name: "AbortError" });
  assert.deepEqual(fx.calls, ["stt"]);
  await assert.rejects(stat(fx.file), { code: "ENOENT" });
});

test("never synthesizes a host error as a successful reply", async () => {
  const fx = fixture();
  fx.params.api.runtime.channel.inbound.dispatch = async ({ delivery }) => {
    await delivery.deliver({ isError: true, text: "internal error" }, { kind: "final" });
  };
  await assert.rejects(runOpenClawVoiceTurn(fx.params), /dispatch failed/);
  assert.deepEqual(fx.calls, ["stt"]);
});

test("does not label invalid synthesis as playable audio", async () => {
  const fx = fixture();
  fx.params.synthesizeSpeech = async () => ({ success: false });
  await assert.rejects(runOpenClawVoiceTurn(fx.params), /invalid or oversized speech/);
});

test("uses a fresh direct voice envelope and explicit suppression", async () => {
  const fx = fixture();
  Object.assign(fx.params.ctxPayload, { agentText: "old", rawText: "old", BodyForCommands: "old" });
  fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
    assert.equal(input.ctxPayload.agentText, "sample input");
    assert.equal(input.ctxPayload.rawText, "sample input");
    assert.equal(input.ctxPayload.CommandInterpretationSuppressed, true);
    assert.equal(input.ctxPayload.AccountId, "lab");
    assert.deepEqual(await input.delivery.deliver({ text: "sample reply" }, { kind: "final" }),
      { visibleReplySent: false, suppression: { reason: "channel_transform" } });
    return { dispatched: true, admission: { kind: "dispatch" } };
  };
  assert.equal((await runOpenClawVoiceTurn(fx.params)).kind, "audio");
});

test("rejects a route for another account before touching the host", async () => {
  const fx = fixture();
  fx.params.route.accountId = "other";
  await assert.rejects(runOpenClawVoiceTurn(fx.params), /resolved account/);
  assert.deepEqual(fx.calls, []);
});

test("distinguishes quiet capture from omitted transcription", async () => {
  const fx = fixture();
  const stt = fx.params.api.runtime.mediaUnderstanding;
  stt.transcribeAudioFile = async () => ({ decision: {
    outcome: "skipped", attachmentProcessing: { 0: "completed" },
  } });
  assert.deepEqual(await runOpenClawVoiceTurn(fx.params), { kind: "empty-input" });
  stt.transcribeAudioFile = async () => ({ decision: { outcome: "skipped", attachments: [{
    attachmentIndex: 0, attempts: [{ outcome: "skipped", reason: "tooSmall: fixture" }],
  }] } });
  assert.deepEqual(await runOpenClawVoiceTurn(fx.params), { kind: "empty-input" });
  stt.transcribeAudioFile = async () => ({ decision: { outcome: "skipped" } });
  await assert.rejects(runOpenClawVoiceTurn(fx.params), /transcription/);
});

for (const cause of ["dropped", "terminal", "delivery", "block-error"]) {
  test(`discards collected text on ${cause}`, async () => {
    const fx = fixture();
    fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
      await input.delivery.deliver({ text: "sample reply" }, { kind: "final" });
      if (cause === "terminal") input.replyOptions?.onAgentRunTerminalOutcome?.("failed");
      if (cause === "delivery") input.delivery.onError?.(new Error("fixture failure"));
      if (cause === "block-error") await input.delivery.deliver({ isError: true }, { kind: "block" });
      return { dispatched: cause !== "dropped", admission: { kind: "dispatch" } };
    };
    await assert.rejects(runOpenClawVoiceTurn(fx.params), /dispatch failed/);
    assert.deepEqual(fx.calls, ["stt"]);
  });
}

for (const outcome of ["failed", "aborted"]) {
  for (const timing of ["before", "after"]) {
    test(`public ${outcome} outcome ${timing} final text prevents synthesis`, async () => {
      const fx = fixture();
      fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
        if (timing === "before") input.replyOptions.onAgentRunTerminalOutcome(outcome);
        await input.delivery.deliver({ text: "sample reply" }, { kind: "final" });
        if (timing === "after") input.replyOptions.onAgentRunTerminalOutcome(outcome);
        // A later completion must not erase a previously observed failure.
        input.replyOptions.onAgentRunTerminalOutcome("completed");
        return { dispatched: true, admission: { kind: "dispatch" } };
      };
      await assert.rejects(runOpenClawVoiceTurn(fx.params), /dispatch failed/);
      assert.deepEqual(fx.calls, ["stt"]);
    });
  }
}

test("public completion succeeds through the settled outcome reader", async () => {
  const fx = fixture();
  fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
    await input.delivery.deliver({ text: "sample reply" }, { kind: "final" });
    input.replyOptions.onAgentRunTerminalOutcome("completed");
    return { dispatched: true, admission: { kind: "dispatch" },
      dispatchResult: { fixtureOutcome: "completed" } };
  };
  assert.equal((await runOpenClawVoiceTurn(fx.params)).kind, "audio");
  assert.deepEqual(fx.calls, ["stt", "tts"]);
});

for (const outcome of ["failed", "aborted"]) {
  for (const callback of [false, true]) {
    test(`settled ${outcome} suppresses synthesis with prior completion callback=${callback}`, async () => {
      const fx = fixture();
      fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
        await input.delivery.deliver({ text: "sample reply" }, { kind: "final" });
        if (callback) input.replyOptions.onAgentRunTerminalOutcome("completed");
        return { dispatched: true, admission: { kind: "dispatch" },
          dispatchResult: { fixtureOutcome: outcome } };
      };
      await assert.rejects(runOpenClawVoiceTurn(fx.params), /dispatch failed/);
      assert.deepEqual(fx.calls, ["stt"]);
    });
  }
}

for (const outcome of ["unknown", undefined]) {
  test(`unrecognized callback outcome ${String(outcome)} prevents synthesis`, async () => {
    const fx = fixture();
    fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
      await input.delivery.deliver({ text: "sample reply" }, { kind: "final" });
      input.replyOptions.onAgentRunTerminalOutcome(outcome);
      return { dispatched: true, admission: { kind: "dispatch" } };
    };
    await assert.rejects(runOpenClawVoiceTurn(fx.params), /dispatch failed/);
    assert.deepEqual(fx.calls, ["stt"]);
  });
}

test("successful command reply without agent callback or outcome remains speakable", async () => {
  const fx = fixture();
  fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
    await input.delivery.deliver({ text: "sample reply" }, { kind: "final" });
    return { dispatched: true, admission: { kind: "dispatch" }, dispatchResult: { commandReply: true } };
  };
  assert.equal((await runOpenClawVoiceTurn(fx.params)).kind, "audio");
  assert.deepEqual(fx.calls, ["stt", "tts"]);
});

test("speaks exactly 8000 trimmed characters, excluding notices", async () => {
  const fx = fixture();
  const reply = "a".repeat(8000);
  fx.params.api.runtime.channel.inbound.dispatch = async ({ delivery }) => {
    await delivery.deliver({ text: "status", isStatusNotice: true }, { kind: "final" });
    await delivery.deliver({ text: "  " }, { kind: "final" });
    await delivery.deliver({ text: ` ${reply} ` }, { kind: "final" });
    return { dispatched: true, admission: { kind: "dispatch" } };
  };
  fx.params.synthesizeSpeech = async (input) => {
    assert.equal(input.text, reply);
    return { success: true, outputFormat: "mp3", fileExtension: ".mp3", audioBuffer: Buffer.from("bytes") };
  };
  assert.equal((await runOpenClawVoiceTurn(fx.params)).replyText, reply);
});

test("forwards cancellation and preserves abort across STT, dispatch and TTS", async () => {
  for (const stage of ["stt", "dispatch", "tts"]) {
    const fx = fixture();
    const controller = new AbortController();
    fx.params.signal = controller.signal;
    const { mediaUnderstanding, channel: { inbound } } = fx.params.api.runtime;
    if (stage === "stt") mediaUnderstanding.transcribeAudioFile = async (_input, execution) => {
      assert.equal(execution?.signal, controller.signal);
      controller.abort();
      return {};
    };
    if (stage === "dispatch") inbound.dispatch = async (input) => {
      assert.equal(input.replyOptions?.abortSignal, controller.signal);
      controller.abort();
      return { dispatched: false };
    };
    if (stage === "tts") fx.params.synthesizeSpeech = async () => {
      controller.abort();
      return { success: false };
    };
    await assert.rejects(runOpenClawVoiceTurn(fx.params), { name: "AbortError" });
  }
});

test("rejects invalid audio metadata", async () => {
  for (const overrides of [{ outputFormat: " " }, { fileExtension: "../file" },
    { audioBuffer: Buffer.alloc(0) }]) {
    const fx = fixture();
    fx.params.synthesizeSpeech = async () => ({ success: true, outputFormat: "mp3",
      fileExtension: ".mp3", audioBuffer: Buffer.from("bytes"), ...overrides });
    await assert.rejects(runOpenClawVoiceTurn(fx.params), /invalid or oversized speech/);
  }
});

test("preserves device prompt without manually assembling tool guidance", async () => {
  const fx = fixture();
  fx.params.conversation = { enabled: true };
  fx.params.voicePrompt = "  Antworte ohne Markdown.  ";
  const inbound = fx.params.api.runtime.channel.inbound;
  const dispatch = inbound.dispatch;
  inbound.dispatch = async input => {
    assert.equal(input.ctxPayload.GroupSystemPrompt, "Antworte ohne Markdown.");
    assert.equal(input.ctxPayload.RawBody, "sample input");
    return dispatch(input);
  };
  await runOpenClawVoiceTurn(fx.params);
});

test("passes the configured location as context without changing the transcript", async () => {
  const fx = fixture();
  fx.params.conversation = { enabled: true };
  fx.params.location = " Küche ";
  fx.params.voicePrompt = "Ohne Markdown.";
  const inbound = fx.params.api.runtime.channel.inbound;
  const dispatch = inbound.dispatch;
  inbound.dispatch = async input => {
    assert.equal(input.ctxPayload.GroupSystemPrompt,
      'Ohne Markdown.\nDiese Sprachanfrage wurde an einem Voice PE an folgendem Standort aufgenommen: "Küche".');
    assert.equal(input.ctxPayload.RawBody, "sample input");
    return dispatch(input);
  };
  await runOpenClawVoiceTurn(fx.params);
});

for (const end of [true, false]) {
  test(`normal voice agent can decide contextual conversation end=${end}`, async () => {
    const { registerConversationAgent } = await import('../src/conversation-agent.mjs');
    const fx = fixture();
    fx.params.conversation = { enabled: true };
    let factory;
    registerConversationAgent({ registerTool(value) { factory = value; } });
    fx.params.api.runtime.mediaUnderstanding.transcribeAudioFile = async () => ({ text:
      end ? 'Danke, ich brauche nichts mehr.' : 'Danke, und wie wird morgen das Wetter?' });
    fx.params.api.runtime.channel.inbound.dispatch = async (input) => {
      assert.equal(input.ctxPayload.GroupSystemPrompt, undefined, "tool guidance belongs to native registration");
      assert.equal(input.ctxPayload.Body, end ? 'Danke, ich brauche nichts mehr.' : 'Danke, und wie wird morgen das Wetter?');
      const tool = factory.create({ sessionKey: fx.params.route.sessionKey,
        messageChannel: 'clawsat', runId: input.replyOptions.runId, assertInvocationCurrent() {} });
      assert.ok(tool);
      if (end) await tool.execute('end', {});
      await input.delivery.deliver({ text: 'sample reply' }, { kind: 'final' });
      return { dispatched: true, admission: { kind: 'dispatch' } };
    };
    const result = await runOpenClawVoiceTurn(fx.params);
    assert.equal(result.kind, 'audio');
    assert.equal(result.replyText, 'sample reply');
    assert.equal(result.endConversation, end);
    assert.deepEqual(fx.calls, ['tts']);
    assert.equal(factory.create({ sessionKey: fx.params.route.sessionKey, messageChannel: 'clawsat' }), null);
  });
}

function decisionFixture(endProbability = 0.95, replyProbability = 0.05) {
  const fx = fixture();
  const controller = new AbortController();
  fx.params.signal = controller.signal;
  fx.params.conversation = { enabled: true, endDetection: 'agent', useDecisionModel: true };
  fx.params.conversationContext = [
    { role: 'user', text: 'Wie lange braucht der Reis?' },
    { role: 'assistant', text: 'Etwa fünfzehn Minuten.' },
  ];
  fx.decisions = [];
  fx.params.onDecision = details => fx.decisions.push(details);
  fx.params.api.runtime.decisions = {
    async evaluate(batch, options) {
      fx.calls.push('decision');
      assert.equal(options.agentId, fx.params.route.agentId);
      assert.equal(options.signal, controller.signal);
      assert.equal(options.purpose, 'clawsat.conversation');
      assert.ok(options.rubricVersion);
      assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 5000);
      options.assertCurrent();
      assert.equal(batch.state.utterance, 'sample input');
      assert.deepEqual(batch.state.conversation, fx.params.conversationContext);
      assert.equal(batch.questions.end_conversation.type, 'boolean');
      assert.equal(batch.questions.reply_required.type, 'boolean');
      return { status: 'ok', result: { answers: {
        end_conversation: { type: 'boolean', probabilityTrue: endProbability },
        reply_required: { type: 'boolean', probabilityTrue: replyProbability },
      } } };
    },
  };
  return { ...fx, controller };
}

test('native Decision closure avoids another agent reply and synthesized audio', async () => {
  const fx = decisionFixture();
  assert.deepEqual(await runOpenClawVoiceTurn(fx.params), { kind: 'conversation-ended' });
  assert.deepEqual(fx.calls, ['stt', 'decision']);
});

test('native Decision can retain a pending reply and end only after its speech', async () => {
  const fx = decisionFixture(0.95, 0.95);
  const result = await runOpenClawVoiceTurn(fx.params);
  assert.equal(result.kind, 'audio');
  assert.equal(result.endConversation, true);
  assert.deepEqual(fx.calls, ['stt', 'decision', 'dispatch', 'tts']);
});

for (const [label, endProbability, replyProbability] of [
  ['continuing question', 0.05, 0.95], ['uncertain acknowledgement', 0.6, 0.45],
  ['non-closing acknowledgement', 0.05, 0.05],
]) {
  test(`native Decision preserves normal agent handling for ${label}`, async () => {
    const fx = decisionFixture(endProbability, replyProbability);
    const result = await runOpenClawVoiceTurn(fx.params);
    assert.equal(result.kind, 'audio');
    assert.equal(result.endConversation, false);
    assert.deepEqual(fx.calls, ['stt', 'decision', 'dispatch', 'tts']);
  });
}

for (const mode of [{ enabled: false, useDecisionModel: true }, { enabled: true }]) {
  test(`Decision integration stays disabled for ${JSON.stringify(mode)}`, async () => {
    const fx = decisionFixture();
    fx.params.conversation = mode;
    assert.equal((await runOpenClawVoiceTurn(fx.params)).kind, 'audio');
    assert.deepEqual(fx.calls, ['stt', 'dispatch', 'tts']);
  });
}

for (const outcome of [
  { status: 'unavailable', reason: 'not-configured' },
  { status: 'unavailable', reason: 'deadline' },
  { status: 'ok', result: { answers: {} } },
  { status: 'ok', result: { answers: {
    end_conversation: { type: 'boolean', probabilityTrue: 0.99 },
    reply_required: { type: 'boolean', probabilityTrue: Number.NaN },
  } } },
]) {
  test(`Decision ${JSON.stringify(outcome)} falls back without dropping the utterance`, async () => {
    const fx = decisionFixture();
    fx.params.api.runtime.decisions.evaluate = async () => { fx.calls.push('decision'); return outcome; };
    const result = await runOpenClawVoiceTurn(fx.params);
    assert.equal(result.kind, 'audio');
    assert.equal(result.endConversation, false);
    assert.deepEqual(fx.calls, ['stt', 'decision', 'dispatch', 'tts']);
  });
}

test('a rejected Decision evaluation preserves the ordinary reply path', async () => {
  const fx = decisionFixture();
  fx.params.api.runtime.decisions.evaluate = async () => {
    fx.calls.push('decision'); throw new Error('synthetic provider failure');
  };
  assert.equal((await runOpenClawVoiceTurn(fx.params)).kind, 'audio');
  assert.deepEqual(fx.calls, ['stt', 'decision', 'dispatch', 'tts']);
});

test('older host without decisions retains the existing agent conversation', async () => {
  const fx = decisionFixture();
  delete fx.params.api.runtime.decisions;
  const result = await runOpenClawVoiceTurn(fx.params);
  assert.equal(result.kind, 'audio');
  assert.equal(result.endConversation, false);
  assert.deepEqual(fx.calls, ['stt', 'dispatch', 'tts']);
});

test('aborting during Decision cannot dispatch or speak late output', async () => {
  const fx = decisionFixture();
  fx.params.api.runtime.decisions.evaluate = async () => {
    fx.calls.push('decision'); fx.controller.abort(); throw new Error('synthetic late error');
  };
  await assert.rejects(runOpenClawVoiceTurn(fx.params), { name: 'AbortError' });
  assert.deepEqual(fx.calls, ['stt', 'decision']);
});

for (const endDetection of ['phrases', 'both', 'agent']) {
  test(`configured closing utterance with detection mode ${endDetection}`, async () => {
    const fx = fixture();
    fx.params.conversation = { enabled: true, endDetection, endPhrases: ['sample input'] };
    const result = await runOpenClawVoiceTurn(fx.params);
    assert.equal(result.endConversation, endDetection !== 'agent');
    assert.deepEqual(fx.calls, ['stt', 'dispatch', 'tts']);
  });
}
