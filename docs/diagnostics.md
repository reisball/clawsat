# Diagnostics and validation

## Automated tests and hardware checks

`npm ci && npm test` exercises provider boundaries, device wake/follow-up,
failure, cancellation, and actual local HTTP fetch of synthesized fixture audio.
The fixture uses SDK doubles; verify actual dispatch on an isolated host. For
hardware acceptance confirm the first reply and follow-up are audible, a failed
turn returns the device to idle, and a disconnect/reconnect does not replay audio.

## Gateway logs

The gateway logger receives one JSON event per invocation at info or warn;
filter by `service: clawsat` and correlate `turnId` across events.
No transcripts, reply text, URLs, device addresses, or secrets are logged.
For example:

```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","service":"clawsat","event":"turn.ended","message":"turn ended","deviceId":"lab-voice","turnId":"b40532c7-c520-42b6-813d-95829750ea91","outcome":"sent"}
```

## Playback on the Voice PE speaker

Set `playbackHost` to an explicit LAN IPv4 address and `playbackPort` to a
port the Voice PE can reach. The device fetches its reply over unencrypted
HTTP. Keep the listener on a trusted LAN, restrict it to the device network,
and do not forward it through a proxy or NAT. Playback URLs are random,
short-lived, and checked against the configured device address.

ClawSat subscribes only on an encrypted Native API connection and reconnects
with a fresh client. It bounds PCM capture by size, silence and time, and converts
supported TTS output to mono 48 kHz PCM16 WAV. Stock firmware fetches the URL supplied
by its native `TTS_END` event. Sending a URL does not establish audibility; this local path is not retried automatically.

A refused unencrypted or API-audio-incompatible connection is never subscribed.
ClawSat disconnects it and retries that device independently with bounded
backoff until shutdown. Refusal does not permanently stop a satellite while
other configured devices are running.
