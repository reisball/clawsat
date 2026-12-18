# Yamaha MusicCast playback

[Documentation](README.md) · [Device settings](configuration.md#device-settings) · [HTTP receiver](http-audio.md)

The [development build](../README.md#build-from-source) can play a Voice PE reply directly on a Yamaha MusicCast speaker. The satellite still handles the wake word and microphone. Its agent, session and encryption key stay the same. The direct playback path has been tested on a MusicCast 20 (WX-021).

## Choose the speaker

Merge these fields into **one existing entry** in `channels.clawsat.devices`. Replace the example address with the speaker's stable LAN IPv4 address. Keep the top-level device `host` pointed at the Voice PE. Remove `externalAudio` from this entry if you used HTTP before.

```json
{
  "output": "musiccast",
  "musiccast": {
    "host": "192.168.1.50",
    "volume": 30
  }
}
```

Volume is an absolute device level. The example uses 30 on a 60-step scale. Choose a comfortable level for the room or omit `volume` to keep the current setting. ClawSat supports the `main` zone on standalone speakers with a maximum level of 60 or less.

Set `channels.clawsat.playbackHost` to the Gateway's LAN IPv4 address and `playbackPort` to a free port, for example 8744. MusicCast and Voice PE share this listener. On a previously HTTP-only account, add both settings.

| Direction | Required connection |
| --- | --- |
| Gateway to speaker | Yamaha Extended Control on TCP 80 and DLNA `/AVTransport/ctrl` on TCP 49154. Set `musiccast.avTransportPort` if the renderer uses a different port. |
| Speaker to Gateway | HTTP to `playbackHost:playbackPort`. Each temporary URL only accepts the configured speaker IP. |

Use a trusted LAN and a DHCP reservation. Control and speech travel over unencrypted HTTP. Avoid NAT and proxies. Enable network standby if the speaker must wake from standby. Run `openclaw config validate`, check that the Gateway applied the configuration and [test a short reply](setup.md#4-check-the-first-reply).

## What happens during a reply

1. ClawSat converts the reply to stereo 48 kHz PCM16 WAV. Replies over 30 seconds fail before any speaker command.
2. The provider checks power, volume, mute, group role and network player status. It skips linked speakers and active or paused network playback. An already powered speaker must be idle on `server`, `net_radio` or `usb`. One Gateway process admits one reply per speaker at a time.
3. ClawSat wakes the speaker if necessary, selects `server` with autoplay disabled, sets a temporary playback URL and applies the optional volume. It sends one play command and watches for `PLAYING` followed by `STOPPED`.
4. ClawSat revokes the URL and attempts to restore volume, input and standby, including on cancellation. It cannot restore a previous DLNA queue or resume a stream. Avoid changing sources or grouping speakers during an announcement.

Each question needs a wake word. The provider never retries a reply or sends it to another speaker. To return to satellite playback, remove `musiccast` and set `output` to `voice_pe` or omit it.

## Diagnostics

Find `output.musiccast` by `turnId` in the [Gateway log](diagnostics.md#gateway-logs). A `completed` result requires an audio download and the expected transport state changes. Listen in the selected room to check audibility. If the result is `outcome_unknown`, check the device before repeating a question.

| Error code | What to check |
| --- | --- |
| `busy`, `grouped`, `muted` | Wait for other playback to finish. Check the input, MusicCast group, mute switch and volume. |
| `unsupported-speaker` | Check the speaker status fields and volume scale. The configured level must fit the device maximum. |
| `encode` | Check FFmpeg, the source format and the 30-second limit. |
| `speaker` | Check network standby, Yamaha control access and whether the device changed state during setup. |
| `transport`, `timeout`, `no-download` | Check the DLNA port, the speaker's return path to the Gateway and the [time limits](turn-lifecycle.md#cancellation-boundaries). |
| `cancelled` | Check for a stop request, disconnect or Gateway shutdown. |
| `restore` | A cleanup command failed. Check playback, volume, source and power on the speaker before trying again. |
