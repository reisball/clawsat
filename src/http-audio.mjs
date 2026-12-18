import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { encodeExternalWav } from "./playback.mjs";

const envName = /^[A-Z][A-Z0-9_]{0,79}$/;
const safeBearer = /^[A-Za-z0-9._~+/-]+=*$/;

export class HttpAudioCredentialError extends TypeError {
  constructor(reason) {
    super("Missing or invalid external audio token");
    this.reason = reason;
  }
}

function endpoint(value, base) {
  if (typeof value !== "string" || !value || value.length > 2048 || /[\s\\]/u.test(value)) return;
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) return;
    if (base && (url.origin !== base.origin || url.href === base.href)) return;
    return url;
  } catch {}
}

const maxStatusBytes = 4096;
const isJson = (value) => /^application\/json(?:\s*;|$)/i.test(value ?? "");

// A single direct request: no ambient proxy, redirect or transparent retry.
function request(url, { method, headers, signal, body }) {
  const io = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = io(url, { method, headers, signal, agent: false }, async (res) => {
      res.on("error", reject);
      const status = res.statusCode;
      const locations = res.headersDistinct.location;
      if (method === "POST" || status !== 200 || !isJson(res.headers["content-type"])) {
        resolve({ status, location: locations?.length === 1 ? locations[0] : undefined });
        res.destroy();
        return;
      }
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of res) {
          size += chunk.length;
          if (size > maxStatusBytes) {
            resolve({ status });
            return; // Closing the iterator destroys the response.
          }
          chunks.push(chunk);
        }
        resolve({ status, body: Buffer.concat(chunks).toString("utf8") });
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    req.end(body);
  });
}

export function validOutputConfig(account) {
  return Array.isArray(account?.devices) && account.devices.every((device) => {
    if (!device) return false;
    if (device.output === undefined || device.output === "voice_pe") return device.externalAudio === undefined;
    const tokenEnv = device.externalAudio?.tokenEnv;
    return device.output === "http" && !!endpoint(device.externalAudio?.url)
      && (tokenEnv === undefined || (typeof tokenEnv === "string" && envName.test(tokenEnv)));
  });
}

export function resolveHttpAudio(config, {
  env = process.env, encode = encodeExternalWav,
  timeoutMs = 90_000, requestMs = 10_000, pollMs = 500,
} = {}) {
  const target = endpoint(config.url);
  if (!target) throw new TypeError("Invalid external audio URL");
  const bearer = config.tokenEnv === undefined ? undefined : env[config.tokenEnv];
  if (config.tokenEnv !== undefined && (typeof bearer !== "string" || bearer.length > 4096 || !safeBearer.test(bearer))) {
    throw new HttpAudioCredentialError(bearer === undefined ? "http-token-missing" : "http-token-invalid");
  }
  const headers = bearer ? { Authorization: "Bearer " + bearer } : {};
  const outcome = (state, errorCode) => ({ state, success: state === "completed", ...(errorCode && { errorCode }) });
  return {
    async play(speech, signal) {
      let sent = false;
      const budget = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      const requestSignal = () => AbortSignal.any([budget, AbortSignal.timeout(requestMs)]);
      try {
        budget.throwIfAborted();
        const wav = await encode({ ...speech, signal: budget });
        budget.throwIfAborted();
        sent = true;
        const submitted = await request(target, { method: "POST", signal: requestSignal(),
          headers: { ...headers, "Content-Type": "audio/wav", "Content-Length": wav.byteLength }, body: wav });
        const statusUrl = endpoint(submitted.location, target);
        if (submitted.status !== 202 || !statusUrl) return outcome("outcome_unknown", "invalid_acceptance");
        while (true) {
          budget.throwIfAborted();
          const response = await request(statusUrl, { method: "GET", signal: requestSignal(),
            headers: { ...headers, Accept: "application/json" } });
          if (response.status !== 200 || response.body === undefined) {
            return outcome("outcome_unknown", "invalid_status");
          }
          const { state } = JSON.parse(response.body);
          if (state === "completed" || state === "failed") return outcome(state);
          if (state !== "queued" && state !== "running") return outcome("outcome_unknown", "invalid_status");
          await delay(pollMs, undefined, { signal: budget });
        }
      } catch {
        return outcome(sent ? "outcome_unknown" : "failed", budget.aborted ? "aborted_or_timed_out" :
          sent ? "transport_or_receipt_error" : "encode_error");
      }
    },
  };
}
