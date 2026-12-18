import {
  ConnectionError, ConnectionTimeoutError, EncryptionKeyInvalidError, EncryptionKeyMissingError,
  EncryptionRequiredError, EspHomeError, NegotiationFailedError, NoiseHandshakeError,
  UnsupportedCapabilityError,
} from "esphome-client";

// Only public esphome-client 2.1.0 types/tags and Node transport errnos.
// Never match messages/class names, inspect addresses or serialize upstream errors.
export function connectionReason(error) {
  try { return classify(error, new Set(), 0); } catch { return "unknown"; }
}

function classify(error, seen, depth) {
  if (!(error instanceof Error) && !(error instanceof DOMException)) return "unknown";
  if (depth >= 8 || seen.has(error)) return "unknown";
  seen.add(error);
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

  // The SDK also uses ConnectionRefusedError for DNS/unreachable/unknown socket
  // faults. Its class alone does NOT prove TCP refusal. Node's multi-address
  // attempts can arrive as an AggregateError in that wrapper's cause.
  if (error instanceof AggregateError && Array.isArray(error.errors) &&
      error.errors.length > 0 && error.errors.length <= 16) {
    const reasons = error.errors.map((cause) => classify(cause, new Set(seen), depth + 1));
    return reasons.every((reason) => reason === reasons[0]) ? reasons[0] : "unknown";
  }
  if (error instanceof AggregateError) return "unknown";
  if (error instanceof ConnectionError && error.cause instanceof AggregateError) {
    return classify(error.cause, seen, depth + 1);
  }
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
    return classify(error.cause, seen, depth + 1);
  }
  return "unknown";
}
