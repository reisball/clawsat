import { encodeAnnouncement } from "./playback.mjs";

// A credential failure skips just this device. Unexpected errors must propagate.
export class OutputCredentialError extends TypeError {
  constructor(message, reason) {
    super(message);
    this.reason = reason;
  }
}

// External providers use a stable, log-safe result. An uncertain delivery
// cannot be retried safely, even if the request itself failed.
export function outputResult(state, errorCode) {
  return { state, success: state === "completed", ...(errorCode && { errorCode }) };
}

export function satelliteOutput(encode = encodeAnnouncement) {
  return {
    id: "voice_pe", satellite: true,
    async play(speech, signal) {
      return { audio: await encode({ ...speech, signal }) };
    },
  };
}
