# Diagnostics and validation

## Automated tests and hardware checks

`npm ci && npm test` exercises provider boundaries, device wake/follow-up,
failure, cancellation, and actual local HTTP fetch of synthesized fixture audio.
The fixture uses SDK doubles; verify actual dispatch on an isolated host. For
hardware acceptance confirm the first reply and follow-up are audible, a failed
turn returns the device to idle, and a disconnect/reconnect does not replay audio.

The offline account-start regression imports the real plugin entry and uses
OpenClaw's public SDK registration and routing, with device/playback I/O doubles.
It runs when the OpenClaw package is resolvable. Without it, that test explicitly
skips; use an existing installation (no download required) to include it:

```sh
OPENCLAW_TEST_SDK_ROOT=/path/to/openclaw npm test
```

## Gateway logs

The gateway logger receives one JSON event per invocation at info or warn;
filter by `service: clawsat` and correlate `turnId` across events.
No transcripts, reply text, URLs, device addresses, or secrets are logged.
For example:

```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","service":"clawsat","event":"turn.ended","message":"turn ended","deviceId":"lab-voice","turnId":"b40532c7-c520-42b6-813d-95829750ea91","outcome":"sent"}
```

### Unavailable device credentials

At account startup, a missing/invalid environment Noise key or configured HTTP
bearer token skips only that device. The warning event
`device.credential_unavailable` includes its configured `deviceId` and one of
`env-key-missing`, `env-key-invalid`, `http-token-missing`, or
`http-token-invalid`. Managed-key failures retain `device.key_unavailable` and
their existing reason codes. Values and environment variable names are not logged.
No output fallback is attempted for a skipped device. If none remain, startup
fails with `No usable ClawSat device credentials` before opening playback.
Structural account configuration errors and unexpected programming errors still
fail startup rather than being treated as credential failures.

## Safe connection failure reasons

`device.connect_failed` includes a fixed `reason` for failures thrown while
connecting or requesting the Assist subscription. The existing `deviceId`
identifies the configured satellite; voice-turn correlation remains unchanged.
Only the reason below is logged, never exception messages, stacks, upstream
codes, cause objects, keys, server names or device addresses. The Native API
client uses a silent SDK logger: SDK warnings (including unknown frame payloads)
are not forwarded to the console or gateway logger. ClawSat's structured events
remain the diagnostic interface.

- `connection-refused`: TCP connection refused.
- `connection-timeout`: SDK connection/handshake bound or TCP timeout.
- `connection-unreachable`: host or network unreachable.
- `name-resolution-failed`: hostname lookup failed or temporarily unavailable.
- `noise-auth-failed`: Noise authentication failed or the SDK rejected the
  encrypted handshake as a key/authentication failure. This does not prove a
  wrong PSK rather than a rejected or tampered reply.
- `hostname-mismatch`: Noise server name differs from the configured identity.
- `encryption-key-invalid`: SDK reports an invalid encryption key.
- `encryption-required`: encryption/key is required, or an unencrypted
  connection was refused locally.
- `unsupported-protocol`: unsupported Noise token or API major version.
- `unsupported-capability`: required capability is unavailable.
- `unknown`: no supported, unambiguous public classification is exposed.

Classification uses the pinned `esphome-client@2.1.0` public error types and
documented tags plus known Node TCP/DNS error codes, not message matching.
The SDK's `ConnectionRefusedError` also wraps other socket failures, so that
class alone is not treated as proof of TCP refusal. SDK connection wrappers
retain their causes; Node multi-address aggregate causes are classified only
when every member is present and agrees, before considering the wrapper type or outer
code. Mixed timeout/refusal attempts therefore remain `unknown` in either order.
Unknown, sparse, mixed, cyclic or excessive cause structures fall back to
`unknown`. Traversal is limited to 128 visits per failure, including repeated
shared subtrees. Upstream array methods are not invoked; only a primitive string from
the fixed reason vocabulary can leave classification. Peer closure or a generic
handshake rejection does not imply an authentication failure.

`device.refused` retains `outcome: "encrypted-api-audio-required"` and adds
`reason: "encryption-required"` or `"unsupported-capability"` for its local
gate. Reasons change diagnostics only, not encryption, pairing or retry policy.
Shutdown cancellation produces no failure event.

A remote Assist ownership refusal has no public error/acknowledgement in the
stock protocol: it cannot be classified from silence. An SDK
`UnsupportedCapabilityError` can be classified if exposed by a wrapper, but
the pinned SDK does not currently throw it from subscription. A successful
subscription call still means only that the request was sent.

## Connection is not Assist ownership

A `device.connected` event means the Noise connection is established and the
Assist subscription was requested. Its `transport: "noise"` and
`assistSubscription: "requested"` fields do not acknowledge subscription
ownership, microphone availability or speaker playback. A real `turn.started`
event is evidence that a voice request reached ClawSat, not that a reply was heard.

The stock ESPHome 2026.3.2 protocol sends no subscription acknowledgement:
[`subscribe_voice_assistant` returns void](https://github.com/esphome/esphome/blob/2026.3.2/esphome/components/api/api.proto#L63).
If another client already owns Assist, the firmware only
[logs and refuses the competing subscription](https://github.com/esphome/esphome/blob/2026.3.2/esphome/components/voice_assistant/voice_assistant.cpp#L421-L445).
ClawSat cannot infer that condition from silence or evict the other owner.
Release the previous Assist client, reconnect ClawSat, then speak a short question
and confirm the reply is heard on the intended device. This protocol behavior is
covered by an offline competing-owner fixture; hardware competition and audibility
are separate acceptance checks, not proven by a connection log.

## Playback on the Voice PE speaker

Set `playbackHost` to an explicit LAN IPv4 address and `playbackPort` to a
port the Voice PE can reach. The device fetches its reply over unencrypted
HTTP. Keep the listener on a trusted LAN, restrict it to the device network,
and do not forward it through a proxy or NAT. Playback URLs are random,
short-lived, and checked against the configured device address.

The URL admits new GET/HEAD requests for 45 seconds. Expiry refuses new
requests (including range requests) but does not stop a transfer already
admitted. Each response remains subject to a seven-second socket idle timeout
and a hard 120-second transfer deadline from admission. Explicit revocation,
disconnect cleanup and server shutdown still release active transfers. The
eight-clip budget includes expired clips with transfers still in flight; their
slots are released when the last response closes. The 16-connection limit and
90-second / 8,640,044-byte local WAV limit are unchanged.

Offline slow-reader tests cover full and range delivery across expiry, resource
limits and cleanup. They do not prove audible completion: separately check a
reply of at least 60 seconds on the Voice PE before claiming hardware acceptance.

ClawSat subscribes only on an encrypted Native API connection and reconnects
with a fresh client. It bounds PCM capture by size, silence and time, and converts
supported TTS output to mono 48 kHz PCM16 WAV. Stock firmware fetches the URL supplied
by its native `TTS_END` event. Sending a URL does not establish audibility; this local path is not retried automatically.

A refused unencrypted or API-audio-incompatible connection is never subscribed.
ClawSat disconnects it and retries that device independently with bounded
backoff until shutdown. Refusal does not permanently stop a satellite while
other configured devices are running.

Each device starts with a 1-second reconnect delay, doubling after every failed,
refused, or short-lived connection up to 30 seconds (1, 2, 4, 8, 16, 30, 30, …).
Only an encrypted API-audio session that lasts at least 30 seconds after the
handshake resets the next delay to 1 second. This fixed threshold spans a full
maximum-backoff interval: a brief successful handshake is not recovery, while a
sustained connection restores fast retries. Elapsed time uses a monotonic clock;
handshake, retry, and post-disconnect cleanup time do not count as stable uptime.
This is a transport-lifetime policy, not proof of Assist ownership or audibility.
Retry state is independent per device, and shutdown interrupts pending waits.
The threshold is internal, not an additional user configuration setting.

## Playback HTTP ranges

The speaker endpoint supports a single byte range on GET: `bytes=start-end`,
`bytes=start-`, or `bytes=-suffixLength`. Satisfiable ranges return 206 with
Content-Range; a valid range outside the clip (including a zero-length suffix)
returns 416. End offsets and suffix lengths are safely clipped to the file.
HEAD ignores Range and returns the full representation headers without a body.

Following [RFC 9110, section 14.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.2),
unknown units are ignored. Unsupported multipart and malformed byte ranges are
also ignored: they receive a normal full 200 response, not multipart output.
Header-size, peer, URL-expiry, connection and transfer limits still apply.
Offline contract tests cover these cases, including large integer offsets.
Which Range forms the tested Voice PE firmware uses has not been measured;
these interoperability checks do not establish a hardware playback defect.
