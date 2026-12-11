# HTTP audio playback

## ClawSat configuration

The default is `"output": "voice_pe"`. To use an external receiver, add these
fields to the existing device entry:

```json
{
  "output": "http",
  "externalAudio": {
    "url": "https://receiver.example/v1/audio-playback",
    "tokenEnv": "CLAWSAT_AUDIO_TOKEN"
  }
}
```

No device recording or OpenClaw routing settings change.

## HTTP audio profile

1. POST the complete WAV as the raw body with `Content-Type: audio/wav`.
   Use signed 16-bit little-endian PCM (16 kHz, mono), up to 30 seconds.
2. On admission, the receiver responds `202 Accepted` and sets `Location`
   to the job status URL. It can be relative to the POST URL or absolute
   on the same origin. The response body is not required.
3. GET the status URL. Return HTTP 200 and `Content-Type: application/json`
   with a JSON object containing `state`: `queued`, `running`, `completed`,
   or `failed`. Completed means the receiver reports playback finished; it
   does not establish human audibility. Failure does not promise that
   nothing played.

The sender connects directly without process proxy settings. It does not
follow redirects, replay a POST or switch speakers.
A broken connection, timeout, or unreadable receipt leaves the result
unknown. An unsuccessful status read also ends polling with an unknown
result; the receiver may still be playing. Polling is bounded to the turn's remaining HTTP output budget;
stopping polling does not cancel the receiver's job. The receiver owns
target selection, scheduling, mixing, pause, overlays and power policy.

Configure a trusted endpoint. Optional `tokenEnv` names a process environment
variable containing a raw bearer token; both requests use it if configured.
Use HTTPS; plain HTTP transmits audio and authorization unencrypted and is
only appropriate for trusted isolated networks. Neither spoken input nor
the agent chooses the URL. Status responses must fit in 4096 bytes.

## Regisseur example

Configure the URL for the Regisseur instance's `/v1/audio-playback` route
and the environment variable holding its application bearer token. This
replaces the pre-release Regisseur-specific configuration; the normal
Voice PE output remains unchanged. The receiver's policy is not configured
through ClawSat.
