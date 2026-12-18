import {
  ConnectionError, ConnectionTimeoutError, EncryptionKeyInvalidError, EncryptionKeyMissingError,
  EncryptionRequiredError, EspHomeError, NegotiationFailedError, NoiseHandshakeError,
  UnsupportedCapabilityError,
} from "esphome-client";

const SAFE_REASONS = new Set([
  "connection-refused", "connection-timeout", "connection-unreachable", "name-resolution-failed",
  "noise-auth-failed", "encryption-key-invalid", "encryption-required", "hostname-mismatch",
  "unsupported-protocol", "unsupported-capability", "unknown",
]);

// Only public esphome-client 2.1.0 types/tags and Node transport errnos.
// Never match messages/class names, inspect addresses or serialize upstream errors.
export function connectionReason(error) {
  try {
    const reason = classify(error, new Set(), 0, { remaining: 128 });
    return typeof reason === "string" && SAFE_REASONS.has(reason) ? reason : "unknown";
  } catch { return "unknown"; }
}

function classify(error, seen, depth, budget) {
  // Shared subtrees must not multiply work despite the per-path depth bound.
  if (budget.remaining-- <= 0) return "unknown";
  if (!(error instanceof Error) && !(error instanceof DOMException)) return "unknown";
  if (depth >= 8 || seen.has(error)) return "unknown";
  seen.add(error);
  // Node's multi-address errors can be wrapped by either ConnectionRefusedError
  // or ConnectionTimeoutError: the SDK picks the type from the outer errno.
  // Inspect all aggregate members first, never that order-dependent summary.
  if (error instanceof AggregateError) {
    const causes = error.errors;
    if (!Array.isArray(causes)) return "unknown";
    const length = causes.length;
    if (length === 0 || length > 16) return "unknown";
    let reason;
    for (let i = 0; i < length; i++) {
      // Do not call upstream array methods or accept holes/inherited members.
      if (!Object.hasOwn(causes, i)) return "unknown";
      const current = classify(causes[i], new Set(seen), depth + 1, budget);
      if (current === "unknown") return "unknown";
      if (i === 0) reason = current;
      else if (current !== reason) return "unknown";
    }
    return reason;
  }
  if (error instanceof ConnectionError && error.cause instanceof AggregateError) {
    return classify(error.cause, seen, depth + 1, budget);
  }
  if (error instanceof ConnectionTimeoutError ||
      (error instanceof DOMException && error.name === "TimeoutError")) return "connection-timeout";
  if (error instanceof EncryptionKeyInvalidError) {
    return error.code === "NOISE_HANDSHAKE_FAILED" ? "noise-auth-failed" : "encryption-key-invalid";
  }
  if (error instanceof EncryptionKeyMissingError || error instanceof EncryptionRequiredError) return "encryption-required";
  if (error instanceof NoiseHandshakeError) {
    switch (error.code) {
      case "AUTH_FAILED": return "noise-auth-failed";
      case "SERVER_NAME_MISMATCH": return "hostname-mismatch";
      case "UNSUPPORTED_TOKEN": return "unsupported-protocol";
      default: return "unknown";
    }
  }
  if (error instanceof NegotiationFailedError && error.code === "API_MAJOR_OUT_OF_RANGE") return "unsupported-protocol";
  if (error instanceof UnsupportedCapabilityError) return "unsupported-capability";

  if (error instanceof ConnectionError || !(error instanceof EspHomeError)) {
    switch (error.code) {
      case "ECONNREFUSED": return "connection-refused";
      case "ETIMEDOUT": return "connection-timeout";
      case "EHOSTUNREACH":
      case "ENETUNREACH": return "connection-unreachable";
      case "ENOTFOUND":
      case "EAI_AGAIN": return "name-resolution-failed";
    }
  }
  if (error instanceof ConnectionError && error.cause !== undefined) {
    return classify(error.cause, seen, depth + 1, budget);
  }
  return "unknown";
}
