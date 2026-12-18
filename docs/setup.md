# Connect your first Voice PE

[Documentation](README.md) · [Configuration reference](configuration.md)

Start with one device and a room where you trust the people who can speak to it. Anyone within microphone range can ask the selected agent to use its available tools. Choose an agent with appropriate permissions.

## 1. Prepare the Gateway

[Install ClawSat](../README.md#installation) in the OpenClaw profile that runs your Gateway. Make sure the plugin is enabled. Configure an agent, speech-to-text (STT) and text-to-speech (TTS) in OpenClaw. Run these checks as the Gateway user.

```sh
openclaw --version
node --version
ffmpeg -version
npm view openclaw@2026.12.3 engines.node
```

Replace the version in the last command with the installed OpenClaw release. The [2026.11.10](https://registry.npmjs.org/openclaw/2026.11.10) and [2026.12.3](https://registry.npmjs.org/openclaw/2026.12.3) packages both specify `>=24.16.0 <25 || >=26.1.0`. Node 24.16.0 is one compatible example. The Gateway service must also see FFmpeg and the correct Node executable.

For guided setup, Voice PE or MusicCast playback, choose a stable LAN IPv4 address on the Gateway and a free TCP port, typically 8744. [HTTP-only configurations](http-audio.md#clawsat-configuration) can omit both on the development build. Allow the selected speaker to reach that port directly. The Gateway connects to the device on TCP 6053 by default. Keep these connections on the trusted LAN.

## 2. Choose one setup path

| Starting point | What to do |
| --- | --- |
| New Voice PE on Linux or macOS | [Join Wi-Fi and pair in a terminal](voice-pe-setup.md). |
| New Voice PE with the development build and an owner conversation | [Ask the agent to inspect it](agent-setup.md) after Wi-Fi enrollment. |
| Known Noise key, including native Windows | [Configure the device manually](#use-an-existing-noise-key). |
| Earlier guided setup stopped | [Check for a retained key](voice-pe-setup.md#if-interrupted-or-unverified) before attempting another write. |

Guided setup appends the device. Skip the manual device example if setup already added it. Both guided paths preserve an explicitly disabled channel. Check `channels.clawsat.enabled` before testing.

### Use an existing Noise key

Put the device's existing ESPHome Noise key in a protected environment variable available to the Gateway service. The value must be canonical Base64 for a nonzero 32-byte key. Keep it out of commands, logs, chat and configuration files.

Merge the example into your profile, preserving other plugins, channels and devices. Replace both example IP addresses. Set `serverName` to the ESPHome name without `.local`, `id` to your chosen device ID and `pskEnv` to the **name** of the variable.

```json
{
  "plugins": { "entries": { "clawsat": { "enabled": true } } },
  "channels": {
    "clawsat": {
      "enabled": true,
      "playbackHost": "192.0.2.10",
      "playbackPort": 8744,
      "devices": [
        {
          "id": "lab-voice",
          "host": "192.0.2.20",
          "serverName": "lab-voice",
          "pskEnv": "LAB_VOICE_NOISE_PSK",
          "followUp": true
        }
      ]
    }
  }
}
```

Native Windows requires an existing key. It cannot run guided pairing or read the POSIX managed key store.

## 3. Select an agent

Merge this entry into your existing `bindings` list. Replace `example-agent` with a configured agent ID and `lab-voice` with the ClawSat device ID from step 2.

```json
{
  "bindings": [
    {
      "agentId": "example-agent",
      "match": {
        "channel": "clawsat",
        "accountId": "default",
        "peer": { "kind": "direct", "id": "lab-voice" }
      }
    }
  ]
}
```

The binding selects which agent hears the request. Each device needs a [distinct session](configuration.md#agent-routing-and-sessions). A room name is additional context and never selects an agent.

The satellite speaker is the default. To change it, merge the [HTTP](http-audio.md#clawsat-configuration) or [MusicCast](musiccast.md) fields into the corresponding device before validation. Keep its original host, key and binding.

## 4. Check the first reply

Run [`openclaw config validate`](https://docs.openclaw.ai/cli/config). Make sure the Gateway has applied the changes, restarting it if required by your reload policy. If you changed the service environment, restart the service with that environment.

1. Release any other client that owns Assist. Look for `device.connected` in the Gateway log.
2. Say the wake word and ask for a short answer. Look for `turn.started` and `turn.ended` with the same `turnId`.
3. Listen on the selected speaker. With local `followUp` enabled, ask a second question without another wake word. The next request after that needs the wake word again.

If the device stays silent, [trace the missing reply](diagnostics.md#trace-a-missing-reply). After adding another device, test the first one again.

[Voice PE setup](voice-pe-setup.md) · [Voice and recording](voice-and-recording.md) · [HTTP audio](http-audio.md)
