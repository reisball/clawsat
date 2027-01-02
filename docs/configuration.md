# Configuration reference

[Documentation](README.md) · [Complete setup example](setup.md#use-an-existing-noise-key)

Enable the installed plugin under `plugins.entries.clawsat.enabled`. Put device and audio settings under `channels.clawsat`. The channel exposes one account named `default`. Unknown properties are rejected by the [plugin manifest](../openclaw.plugin.json).

## Channel settings

| Field | Value | Effect |
| --- | --- | --- |
| `enabled` | Boolean | Must be `true` to start. Guided setup enables the channel if unset and preserves an explicit `false`. |
| `playbackHost` | Gateway LAN IPv4 | Bind to a specific local interface. `0.0.0.0` is rejected. |
| `playbackPort` | Integer 1–65535 | Free TCP port on the Gateway. Guided setup suggests 8744. Required for Voice PE and MusicCast. |
| `devices` | Array of 1–4 devices | Each device needs a unique ID and IPv4 address. |
| `defaults` | Optional object | Sets the five shared [voice options](#voice-options). |

If any configured device uses `voice_pe` or `musiccast`, or omits `output`, both playback settings are required. On an HTTP-only account you can omit both. Any supplied values must still be valid. Version 0.2.0 opens a single shared listener only when at least one device using Voice PE or MusicCast playback has usable credentials. A bind error then prevents startup.

## Device settings

Each entry in `devices` needs `id`, `host`, `serverName` and exactly one [credential source](#credentials).

| Field | Value | Effect |
| --- | --- | --- |
| `id` | 1–40 characters, matching `^[a-z][a-z0-9-]{0,39}$` | Stable direct peer ID. Start with a lowercase letter. |
| `host` | Device LAN IPv4 | Native API destination and expected source address for Voice PE audio downloads. |
| `port` | Integer 1–65535, default 6053 | Native API port. Guided setup uses 6053. |
| `serverName` | 1–63 characters | Exact ESPHome hostname without `.local`. Guided setup accepts letters, digits and hyphens, starting with a letter or digit. |
| `location` | Single line, up to 100 characters | Optional room context. Guided setup requires literal, nonempty room text. |
| `followUp` | Boolean, default `false` | Allow one hands-free follow-up on the Voice PE. Ignored for HTTP and MusicCast. |
| `output` | `voice_pe` (default), `http` or `musiccast` | Choose the speaker path for this device. |
| `externalAudio` | Object | Required for `http` and forbidden otherwise. |
| `externalAudio.url` | Absolute HTTP(S) URL, up to 2,048 characters | Trusted receiver endpoint without embedded credentials or a fragment. Prefer HTTPS. |
| `externalAudio.tokenEnv` | Optional environment variable name | Supplies a raw bearer token for both POST and GET. See [HTTP audio](http-audio.md). |
| `musiccast` | Object | Required for `musiccast` and forbidden otherwise. [Setup and example](musiccast.md) |
| `musiccast.host` | Private LAN IPv4 | Speaker address for control and audio download. |
| `musiccast.zone` | Optional, `main` only | Main zone on a standalone speaker. |
| `musiccast.volume` | Optional integer 1–60 | Temporary device level, limited by the speaker maximum. Omit to keep its current level. |
| `musiccast.avTransportPort` | Integer 1–65535, default 49154 | DLNA AVTransport control port. |

Guided setup also rejects duplicate hostnames and managed MAC addresses. A device can override each shared voice option directly in its entry.

## Credentials

| Field | How to use it |
| --- | --- |
| `pskEnv` | Name the protected Gateway environment variable containing the existing Noise key. Available on all supported platforms. |
| `managedKeyMac` | Written by guided setup. Twelve lowercase hexadecimal digits identify the protected key in the Gateway profile. The record is bound to the device ID and server name. Linux and macOS only. |

Use environment names starting with an uppercase letter, followed by uppercase letters, digits or underscores, up to 80 characters total. Never put credential values in these fields. A missing or invalid credential [skips the affected device](diagnostics.md#unavailable-device-credentials) in 0.2.0.

## Voice options

Set these under `channels.clawsat.defaults` or directly on one device. The device value wins. See [recording examples](voice-and-recording.md#adjust-one-room).

| Field | Allowed value | Default |
| --- | --- | --- |
| `voicePrompt` | Up to 2,000 characters. An empty string clears an inherited prompt. | No prompt |
| `captureMs` | 1,000–30,000 ms | 12,000 |
| `endSilenceMs` | 200–5,000 ms | 700 |
| `minSpeechMs` | 20–1,000 ms | 100 |
| `rmsThreshold` | 1–32,767 PCM16 amplitude units | 350 |

### Optional conversation mode

Per-device `conversation` is supported only with `voice_pe` output. It is not inherited from `defaults`. See the [conversation guide](voice-and-recording.md#conversation-mode) for the wake/listen cycle and hardware verification boundary.

| Field | Accepted value | Default |
| --- | --- | --- |
| `enabled` | Boolean | `false` |
| `maxFollowUps` | Integer 0–1,000 or `"unlimited"`; additional recordings after the wake-word turn | 3 |
| `idleTimeoutMs` | Integer 1,000–30,000 ms; initial follow-up silence | 3,000 |
| `endDetection` | `"agent"`, `"phrases"` or `"both"` | `"both"` |
| `endPhrases` | Up to 20 nonblank single-line phrases, each at most 200 characters | Empty list |
| `useDecisionModel` | Boolean; opt in to [native Decision assistance](voice-and-recording.md#optional-native-decision-assistance) with the routed agent's centrally configured model | `false` |

When enabled, this mode supersedes `followUp`. Disabling it preserves the existing option, voice prompt, routing and recording settings. Unknown or invalid conversation settings are rejected. The natural ending tool is turn- and run-bound and does not change agent permissions or reset its session.

## Agent routing and sessions

Use [a direct peer binding](setup.md#3-select-an-agent) for each device that needs a specific agent. The Gateway resolves the account, agent and session from configuration before processing audio. ClawSat requests `per-account-channel-peer` scope and checks for a session key ending in `:clawsat:default:direct:<device-id>`. Avoid aliases or global session rules that collapse devices into one conversation.

Spoken text cannot select a route or invoke OpenClaw chat commands. It still reaches the agent as a request. Review the tools available to that agent before placing a satellite in a shared room.

[Project home](../README.md) · [Diagnose startup failures](diagnostics.md#trace-a-missing-reply)
