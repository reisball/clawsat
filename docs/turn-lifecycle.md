# Turn cancellation and cleanup

[Documentation](README.md) · [Diagnostics](diagnostics.md)

A voice turn begins when the satellite requests audio capture. The protocol can end while an earlier provider call is still finishing. This distinction explains why a cancelled question can disappear immediately but a reconnect can take longer.

## Follow one turn

1. **Connect.** The Gateway resolves a distinct route per configured device. Each device has its own encrypted Native API connection, Assist subscription and retry delay.
2. **Capture.** One request is active per connection. Duplicate starts during an active turn are ignored. After cancellation or timeout, a new start receives a Native API error response while earlier processing is still settling; it is not queued. ClawSat receives PCM frames in wire order and stops at [the recording limits](voice-and-recording.md#tune-the-microphone). `STT_START` marks capture readiness; `STT_VAD_START` follows only after speech qualifies, once per recording. A silent or cancelled pre-speech recording does not report detected speech.
3. **Transcribe and reply.** A temporary WAV goes to OpenClaw STT. Empty input stops before dispatch. The agent receives the transcript in the configured session. Only final reply text goes to TTS. Empty replies produce no audio. The public OpenClaw `replyOptions.onAgentRunTerminalOutcome` callback suppresses synthesis when it reports a failed or aborted run, even if final text was already collected. After dispatch settles, ClawSat also uses the public SDK `readAgentRunTerminalOutcome(result.dispatchResult)` accessor. This catches recorded recovery failures or aborts even without another callback. No private symbol is read directly. Successful command replies may have neither an agent callback nor a recorded agent outcome.
4. **Deliver.** Local playback publishes an in-memory WAV and sends its URL to the Voice PE. A new accepted start revokes the previous clip. [HTTP output](http-audio.md) sends one POST and follows the receiver's job status. [MusicCast](musiccast.md) publishes a speaker-specific WAV, starts DLNA playback and watches the transport until it stops.
5. **Finish.** ClawSat logs `turn.ended` with the turn ID and outcome. Local `sent` means the URL was issued. A listener must check actual sound.

## Cancellation boundaries

Once capture finishes, a 90-second response timer covers normal processing. HTTP and MusicCast replace that timer with their own budgets when delivery begins.

| Stage | What happens on cancellation |
| --- | --- |
| Transcription | OpenClaw gets `signal` and `assertCurrent` plus a 30-second transcription timeout. ClawSat removes the temporary file once the provider settles. |
| Agent dispatch | `replyOptions.abortSignal` and `assertAuthority` propagate cancellation. Late text cannot trigger synthesis. |
| Buffered synthesis | The inspected `synthesizeSpeech` interface has provider timeouts and no caller abort signal. ClawSat waits for settlement and discards late audio. |
| Local conversion | Abort terminates FFmpeg and waits for process close. The encoder has a 15-second limit. |
| HTTP conversion and requests | A shared 90-second budget covers the whole output and each request has a 10-second budget. Aborting local work may leave a remote job playing. There is no replay or speaker fallback. |
| MusicCast | A 60-second budget covers conversion, setup and playback. Requests have a 3.5-second limit. Cleanup revokes the clip and attempts to stop unfinished playback and restore settings within a separate 15-second budget. |

## Disconnect and shutdown

Cancellation, timeout or disconnect ends the active protocol turn immediately, but does not release its processing slot. Each device permits at most one unfinished processing operation. A new request is accepted only after the underlying operation actually resolves or rejects; a sibling device remains independent. ClawSat retains the processing promise for every unfinished turn, including previously cancelled turns. It observes late failures and prevents stale results from publishing local audio.

On detach the connection stops accepting input and exposes one shared promise for cleanup before invoking abort handlers or diagnostics. A callback that triggers another detach waits on the same work. Diagnostic exceptions cannot interrupt cleanup. Reconnect waits for the old connection's work to finish. Account shutdown also closes the playback server.

There is no fixed grace period. A provider that ignores its timeout and never settles can block new turns on that device, reconnect or shutdown. Check provider timeouts when the delay exceeds the [normal reconnect schedule](diagnostics.md#reconnect-timing).

## Offline regression coverage

After `npm ci`, run `npm test`. For a focused strict rejection check, use `node --unhandled-rejections=strict --test test/satellite.test.mjs`. Fixtures hold transcription, dispatch, synthesis, encoding and HTTP output open while testing cancellation, timeouts, disconnect and shutdown. Tests also cover late failures, refusal while old work remains pending, independent sibling devices, reentrant cleanup, temporary files and reconnect ordering. FFmpeg and loopback HTTP checks exercise aborts and time limits without a satellite.

[Developer checks](https://github.com/reisball/clawsat/blob/main/CONTRIBUTING.md) · [Hardware checks](diagnostics.md#automated-tests-and-hardware-checks)

## Optional multi-turn conversation

The opt-in [conversation mode](voice-and-recording.md#conversation-mode) keeps the existing capture → STT → dispatch → TTS → playback path. Only the next-listen decision changes. Its finite budget belongs to one native conversation chain on one authenticated connection; reconnect, terminal failure, cancellation and silence clear it. A matching native ID consumes another configured follow-up round; an unmatched ID starts a new budget.

During an eligible normal agent dispatch, `clawsat_end_conversation` is exposed only for the matching session, channel and explicit SDK run ID. Native manifest loading metadata requests direct visibility, and registration-level `promptGuidance` supplies tool-use instructions only when the host admits the tool. Its factory captures the current scope, execution rechecks host invocation lifetime and cancellation, and `finally` removes the scope after dispatch. Retained tools cannot end a newer turn. The decision travels as adapter metadata, not markers in spoken text. Existing callback/settled-outcome failure checks still gate synthesis.

After a successful reply, the plugin requests continuation through `INTENT_END` and the firmware waits for playback before sending its next request. Quiet timing begins at that request, never at `TTS_END`. Terminal non-speech paths explicitly clear continuation before ending the native run. Hardware timing remains a firmware-specific acceptance check, not an implication of the plugin's `sent` outcome.
