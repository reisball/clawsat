# Diagnostics and validation

[Documentation](README.md) · [First device](setup.md) · [Configuration](configuration.md)

## Trace a missing reply

Start with the last observable event for the affected device. A successful connection, a spoken request and an audible reply are three separate checks.

| Last observation | What to check next |
| --- | --- |
| The account never starts | Run `openclaw config validate`. Check plugin and channel enablement, distinct device routes, usable credentials and, for Voice PE or MusicCast, a free playback port. |
| One device is missing | Look for [credential warnings](#unavailable-device-credentials). Check the Gateway service environment and selected profile. |
| `device.connect_failed` or `device.refused` | Match the [connection reason](#safe-connection-failure-reasons) to the device address, hostname, Noise key or API capabilities. |
| `device.connected` without `turn.started` | After a cancellation/timeout, earlier provider work may still hold the processing slot; new starts are refused until it settles. Otherwise check [Assist ownership](#connection-is-not-assist-ownership), the wake word and microphone. |
| `turn.ended` with `empty-input` | Try a clear phrase. Check the [recording settings](voice-and-recording.md#tune-the-microphone) and STT configuration. |
| `turn.ended` with `empty-reply` | Check the selected agent and whether it returned final text suitable for speech. |
| `turn.ended` with `failed` | Check STT, agent dispatch, TTS, FFmpeg and [duration limits](voice-and-recording.md#local-reply-duration). The event alone cannot identify the failing stage. |
| `sent` without sound | Check [direct LAN access](#playback-on-the-voice-pe-speaker), volume and whether a new wake revoked the previous clip. |
| `output.http` | Check the [receiver status](http-audio.md#when-playback-is-uncertain) and its selected speaker. A remote job may still be playing. |
| `output.musiccast` | Check [speaker status and error codes](musiccast.md#diagnostics). Verify that the speaker can reach the playback port. |

Both external providers report `external-completed` on success. For `cancelled` or `disconnected`, check the device's stop request or connection history and the [cleanup rules](turn-lifecycle.md#disconnect-and-shutdown).

## Gateway logs

Filter the Gateway log for JSON events with `service` set to `clawsat`. Follow `deviceId` across reconnects and `turnId` through one request. ClawSat uses info and warn levels. Its events omit transcripts, reply text, URLs, device addresses and secrets. Remove identifying device IDs before sharing logs.

```json
{
  "timestamp": "2026-01-01T12:00:00.000Z",
  "level": "info",
  "service": "clawsat",
  "event": "turn.ended",
  "message": "turn ended",
  "deviceId": "lab-voice",
  "turnId": "b40532c7-c520-42b6-813d-95829750ea91",
  "outcome": "sent"
}
```

### Unavailable device credentials

In 0.2.0, expected credential failures skip only the affected device at startup. ClawSat logs neither values nor variable names. There is no fallback to another credential or speaker.

| Event | Reason or action |
| --- | --- |
| `device.credential_unavailable` | `env-key-missing` or `env-key-invalid` indicates a missing or invalid Noise key. `http-token-missing` or `http-token-invalid` concerns the receiver token. |
| `device.key_unavailable` | Check the managed record, device ID, hostname, platform and [file permissions](voice-pe-setup.md#protected-key-storage). Preserve the original key. |
| `No usable ClawSat device credentials` | All devices were skipped. Startup stopped before opening the playback listener. |

Invalid configuration structure, routing errors and unexpected programming errors still fail account startup.

## Safe connection failure reasons

`device.connect_failed` covers errors thrown during connection or the Assist subscription request. `device.refused` records `encrypted-api-audio-required` when the local check rejects an unencrypted connection or a device without API audio. These connections never subscribe. Shutdown cancellation produces no failure event.

| Reason | Meaning |
| --- | --- |
| `connection-refused` | TCP connection refused. Check the destination port. |
| `connection-timeout` | TCP, connection or handshake time limit reached. |
| `connection-unreachable` | Host or network unreachable. |
| `name-resolution-failed` | Hostname lookup failed or was temporarily unavailable. |
| `noise-auth-failed` | Noise authentication failed or the SDK rejected the handshake. This alone cannot establish that the configured key is wrong. |
| `hostname-mismatch` | The announced server name differs from `serverName`. |
| `encryption-key-invalid` | The SDK rejected the key. |
| `encryption-required` | Encryption or a key is required, or an unencrypted connection was refused. |
| `unsupported-protocol` | Unsupported Noise token or API major version. |
| `unsupported-capability` | A required capability such as API audio is missing. |
| `unknown` | The available evidence does not support one reason. |

ClawSat uses public error types and tags from `esphome-client@2.1.0` and known Node TCP/DNS codes. The SDK logger is silent. Raw frames, exception messages, causes, stack traces and upstream codes stay out of structured events.

The SDK's `ConnectionRefusedError` can wrap other socket failures. For multi-address errors every member must be present and agree before the wrapper is considered. Mixed, sparse, cyclic or excessive cause structures fall back to `unknown`. Classification permits at most 128 visits, including shared subtrees, without invoking upstream array methods. Peer closure alone cannot establish an authentication failure.

## Connection is not Assist ownership

`device.connected` with `transport: "noise"` and `assistSubscription: "requested"` means the encrypted connection is up and ClawSat requested Assist. A `turn.started` event confirms that a voice request reached the plugin.

On stock ESPHome 2026.3.2 the [subscription has no acknowledgement](https://github.com/esphome/esphome/blob/2026.3.2/esphome/components/api/api.proto#L63). If another client owns Assist, [firmware logs and refuses the request](https://github.com/esphome/esphome/blob/2026.3.2/esphome/components/voice_assistant/voice_assistant.cpp#L421-L445). The pinned SDK exposes no subscription refusal in this case. ClawSat cannot infer ownership from silence or evict another owner.

Release the previous Assist client, reconnect ClawSat and try a short question. Confirm the reply on the intended speaker.

## Reconnect timing

Each device retries independently after 1, 2, 4, 8, 16 and then 30 seconds. Failures, refused connections and short sessions increase the delay. A session with encryption and API audio must last at least 30 seconds after the handshake to reset the next delay to one second.

ClawSat measures connected time with a monotonic clock. Handshake, retry and [cleanup time](turn-lifecycle.md#disconnect-and-shutdown) do not count. The threshold is internal. Shutdown interrupts pending waits.

## Playback on the Voice PE speaker

Set `playbackHost` to the Gateway's LAN IPv4 address and `playbackPort` to a port reachable directly by the Voice PE. The device fetches the URL from `TTS_END` over **unencrypted HTTP**. Keep the listener on a trusted LAN, restrict it to the device network and avoid proxies and NAT. Each random URL is checked against the configured device address. Do not share it.

| Limit | Behavior |
| --- | --- |
| 45 seconds | New GET and HEAD requests are allowed until expiry. An already admitted transfer can finish. |
| 7 seconds idle, 120 seconds total | Each response has a socket idle timeout and a hard transfer deadline measured from admission. |
| 8 clips, 16 connections | Expired clips with active transfers keep their slot until the last response closes. Revocation, disconnect and shutdown close active transfers. |
| 90 seconds, 8,640,044 bytes | Maximum local WAV including its header. The device receives mono 48 kHz PCM16. |

A new accepted start revokes the previous URL. Local playback has no automatic retry. See [local reply duration](voice-and-recording.md#local-reply-duration) for encoding limits.

## Playback HTTP ranges

GET supports one byte range in the form `bytes=start-end`, `bytes=start-` or `bytes=-suffixLength`. A satisfiable range returns 206 and `Content-Range`. Oversized end offsets and suffixes are clipped to the file. A valid range outside the clip or a zero-length suffix returns 416. HEAD returns full headers without a body and ignores Range.

The server ignores unknown units as described in [RFC 9110 section 14.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.2). Malformed or multipart ranges also receive the full 200 response. Header, peer, expiry and transfer limits still apply. The actual range forms used by Voice PE firmware have not been measured.

## Automated tests and hardware checks

Run `npm ci` and `npm test` from a checkout. Tests use synthetic audio, SDK doubles, FFmpeg and loopback HTTP. See [Contributing](https://github.com/reisball/clawsat/blob/main/CONTRIBUTING.md) for the optional SDK checks and platform limitations.

For a separate hardware check on an authorized device, record the Gateway, firmware and output versions. Confirm a short reply, one enabled local follow-up and a local reply of at least 60 seconds are audible. Check return to idle after failure and verify reconnect does not replay audio. For HTTP, check receiver completion and listen at the selected speaker. For MusicCast, confirm the intended room, the temporary level and restoration of volume, input and standby. Record anything you could not verify.

[Configuration](configuration.md) · [Setup recovery](voice-pe-setup.md#if-interrupted-or-unverified) · [Turn lifecycle](turn-lifecycle.md)
