# HTTP audio playback

[Documentation](README.md) · [Configuration reference](configuration.md#device-settings)

Use an HTTP receiver when another service controls the speaker. For direct Yamaha playback see [MusicCast](musiccast.md). The Voice PE still captures the question and the same OpenClaw agent handles it. The receiver chooses the playback target.

| Behavior | Voice PE speaker | External receiver |
| --- | --- | --- |
| Device setting | `output: "voice_pe"` or omitted | `output: "http"` |
| Transfer | Voice PE fetches a temporary URL from the Gateway | Gateway posts one WAV and polls the receiver |
| Format | Mono PCM16 at 48 kHz, up to 90 s | Mono PCM16 at 16 kHz, up to 30 s |
| Hands-free follow-up | Optional | Always off, even with `followUp: true` |
| Successful turn | `sent` when the URL is handed off | `external-completed` when the receiver reports completion |

## ClawSat configuration

Merge these fields into one existing device. Remove any `musiccast` block from that device. In the development build, you can omit `playbackHost` and `playbackPort` when **every** device uses HTTP. No local listener opens, even if valid settings remain from a previous setup. Release v0.1.1 still needs both settings and a free port.

To switch one device back to the Voice PE speaker, remove `externalAudio`, set `output` to `voice_pe` and supply both playback settings on the channel.

```json
{
  "output": "http",
  "externalAudio": {
    "url": "https://receiver.example/v1/audio-playback",
    "tokenEnv": "CLAWSAT_AUDIO_TOKEN"
  }
}
```

Replace the example URL with a trusted endpoint. Only configuration chooses it. Use HTTPS. Plain HTTP exposes audio and authorization on the network and is suitable only on a trusted isolated network.

If the receiver needs authentication, put the raw token in a protected Gateway environment variable. Set `tokenEnv` to its name. ClawSat adds the Bearer prefix on the POST and every status GET. Omit `tokenEnv` for an unauthenticated receiver. A configured token must be present, contain valid bearer characters and fit within 4,096 characters.

## HTTP audio profile

1. **Submit audio.** The Gateway sends a single POST with `Content-Type: audio/wav` and the complete WAV as the raw body. Use little-endian signed PCM16 at 16 kHz, mono, up to 30 seconds.
2. **Accept a job.** Respond with `202 Accepted` and one `Location` header identifying a distinct status URL. It can be relative to the POST URL or absolute on the same origin. A response body is optional.
3. **Report status.** The Gateway requests the status URL immediately, then waits 500 ms between pending results. Return HTTP 200 and `Content-Type: application/json`. The body must fit in 4,096 bytes.

```json
{ "state": "running" }
```

| Receiver state | Gateway action |
| --- | --- |
| `queued` or `running` | Continue polling within the remaining budget. |
| `completed` | Report external completion. Check audibility separately. |
| `failed` | End the turn as failed. Some audio may already have played. |

**Duration limit.** The development build accepts exactly 30 seconds (480,000 samples at 16 kHz). ClawSat counts decoded samples even across timestamp gaps. One extra sample rejects the entire reply before any POST. The receiver gets no partial audio.

## When playback is uncertain

The Gateway connects directly, ignores ambient proxy settings and follows no redirects. Its 90-second HTTP budget includes conversion, submission and polling. Each request has a 10-second limit. A broken connection, timeout, invalid receipt or unreadable status after submission can produce `output.http` with `outcome_unknown`. Check the receiver's job history before doing anything that might replay audio.

ClawSat never repeats the POST or switches speakers automatically. Ending polling cannot cancel an accepted remote job. The receiver controls scheduling, mixing, pause, overlays and power policy.

## Regisseur example

Use your Regisseur instance's `/v1/audio-playback` route and name the environment variable holding its application bearer token. This replaces pre-release Regisseur-specific fields. Configure target selection and playback policy in Regisseur.

[Trace a missing reply](diagnostics.md#trace-a-missing-reply) · [Cancellation boundaries](turn-lifecycle.md#cancellation-boundaries)
