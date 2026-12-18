import { resolveHttpAudio, validHttpAudio } from "./http-audio.mjs";
import { resolveMusicCast, validMusicCast } from "./musiccast.mjs";
import { satelliteOutput } from "./output-contract.mjs";

// A provider owns its settings, credentials and delivery budget. Only native
// satellite playback hands encoded audio back to the Assist event stream.
const providers = new Map([
  ["voice_pe", { needsPlayback: true, create: () => satelliteOutput() }],
  ["http", { key: "externalAudio", needsPlayback: false, validate: validHttpAudio, create: resolveHttpAudio }],
  ["musiccast", { key: "musiccast", needsPlayback: true, validate: validMusicCast, create: resolveMusicCast }],
]);

function providerFor({ output = "voice_pe" }) {
  return providers.get(output);
}

export function needsPlayback(device) {
  return !!device && providerFor(device)?.needsPlayback;
}

export function validOutputConfig(account) {
  return Array.isArray(account?.devices) && account.devices.every(device => {
    if (!device) return false;
    const provider = providerFor(device);
    if (!provider) return false;
    for (const other of providers.values()) {
      if (other !== provider && other.key && device[other.key] !== undefined) return false;
    }
    return !provider.key || provider.validate(device[provider.key]);
  });
}

export function resolveOutput(device) {
  const provider = providerFor(device);
  if (!provider) throw new TypeError("Unknown output provider");
  const config = provider.key ? device[provider.key] : undefined;
  return { ...provider.create(config), id: device.output ?? "voice_pe" };
}
