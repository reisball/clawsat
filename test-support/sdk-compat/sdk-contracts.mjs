// Test-only expectations; never infer a contract from the reader under test.
export function usesLegacyToolLoading(version) {
  // The November extended-stable normalizer (checked at 2026.11.10/.36)
  // and 2026.12.6 ignore loading; stable 2026.12.16 and newer preserve it.
  // A changed normalizer must fail the real-SDK assertion, not adapt silently.
  return /^2026\.11\.\d+$/.test(version) || version === "2026.12.6";
}

export function usesPrivateToolLoadingPlanner(version) {
  // 2026.12.13 preserves the manifest loading hint but does not export the
  // planner helper. Skip only that internal check, never the manifest assertion.
  return version === "2026.12.13";
}

export function usesLegacyAgentOutcome(version) {
  // The November extended-stable line from 2026.11.33 retains completed/failed:
  // https://github.com/openclaw/openclaw/blob/v2026.11.34/src/channels/turn/agent-run-terminal-outcome.ts
  // Later patches are expected to retain this contract. A changed reader must
  // still fail the real-SDK assertion, rather than silently adapt to its output.
  const novemberPatch = /^2026\.11\.([1-9]\d*)$/.exec(version)?.[1];
  return version === "2026.11.10" || version === "2026.12.6" ||
    (novemberPatch !== undefined && Number(novemberPatch) >= 33);
}
