// Test-only expectations; never infer a contract from the reader under test.
export function usesLegacyAgentOutcome(version) {
  // The November extended-stable line from 2026.11.33 retains completed/failed:
  // https://github.com/openclaw/openclaw/blob/v2026.11.34/src/channels/turn/agent-run-terminal-outcome.ts
  // Later patches are expected to retain this contract. A changed reader must
  // still fail the real-SDK assertion, rather than silently adapt to its output.
  const novemberPatch = /^2026\.11\.([1-9]\d*)$/.exec(version)?.[1];
  return version === "2026.11.10" || version === "2026.12.6" ||
    (novemberPatch !== undefined && Number(novemberPatch) >= 33);
}
