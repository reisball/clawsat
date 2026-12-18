# Turn cancellation and cleanup

A cancelled, timed-out, or disconnected turn stops the Assist protocol immediately.
Cancellation is not the same as resource cleanup: the connection still owns its
processing promise until transcription, agent dispatch, synthesis, encoding, and
any external HTTP output have actually settled. Disconnect and channel shutdown
join that work before reconnecting or returning. Detach publishes the shared drain
before invoking synchronous abort or diagnostic callbacks; reentrant detach calls
join the same work. Diagnostic exceptions cannot interrupt turn teardown. This
includes earlier cancelled turns that are no longer the current Assist turn.
Late local results cannot publish or start playback; late failures are observed
rather than left as unhandled rejections.

## Cancellation boundaries

- Transcription uses the SDK execution `signal` and `assertCurrent` hooks, with
  the existing 30-second transcription timeout. Temporary input is removed after
  transcription settles, not while a provider might still be reading it.
- Agent dispatch uses `replyOptions.abortSignal` and `assertAuthority`.
- Buffered `synthesizeSpeech` has provider timeout configuration but no caller
  AbortSignal parameter in the inspected SDK contract. ClawSat does not invent
  one or race away from the synthesis promise. It waits for real settlement and
  discards the result if cancellation happened meanwhile.
- Local encoding passes the signal to the encoder, kills ffmpeg on abort, and
  waits for process close. The existing encoding limit is 15 seconds.
- HTTP output passes cancellation through encoding and requests. It retains its
  separate 90-second total budget and 10-second per-request budget; the voice
  response timer is intentionally replaced when HTTP output starts. No replay or
  local fallback is attempted after an uncertain HTTP outcome. Draining local
  encoding and requests does not cancel an already accepted job on the external
  service: that job (and its playback) may continue despite local abort. Local
  settlement is not evidence that remote playback stopped.

Cleanup adds no fixed grace period or arbitrary sleep. Cooperative work can drain
immediately; non-cancellable work remains dependent on the SDK/provider's actual
settlement and configured timeouts. In particular, a provider that never settles
and ignores its timeout can block reconnect or shutdown. ClawSat cannot promise
both a hard shutdown deadline and complete cleanup of such work through the
current SDK. A timeout race alone would only hide the work, not cancel it.

## Offline regression coverage

`node --unhandled-rejections=strict --test` covers deliberately pending STT, agent,
TTS, encoding, and HTTP fixtures, late success/rejection, timeout/cancel/disconnect/
shutdown, multiple old turns, reentrant detach, temporary-file cleanup, and
reconnect ordering. Local ffmpeg and loopback HTTP tests exercise transport aborts
and request budgets. No satellite or external voice service is needed.
