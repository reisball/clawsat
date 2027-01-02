import { test } from "node:test";
import assert from "node:assert/strict";
import { usesLegacyAgentOutcome, usesLegacyToolLoading, usesPrivateToolLoadingPlanner } from "../test-support/sdk-compat/sdk-contracts.mjs";

test("loading fixture keeps verified older normalizers separate from modern hosts", () => {
  for (const version of ["2026.11.10", "2026.11.36", "2026.11.99", "2026.12.6"])
    assert.equal(usesLegacyToolLoading(version), true, version);
  for (const version of ["2026.12.13", "2026.12.16", "2026.12.25", "2027.1.1-beta.1", "2027.1.1"])
    assert.equal(usesLegacyToolLoading(version), false, version);
});

test("planner fixture excludes only the unexported 2026.12.13 helper, not its loading metadata", () => {
  assert.equal(usesPrivateToolLoadingPlanner("2026.12.13"), true);
  assert.equal(usesLegacyToolLoading("2026.12.13"), false);
  for (const version of ["2026.11.10", "2026.11.36", "2026.12.6", "2026.12.12",
    "2026.12.14", "2026.12.16", "2026.12.27", "2027.1.1-beta.1",
    "2026.12.13-beta.1", "v2026.12.13", "", undefined])
    assert.equal(usesPrivateToolLoadingPlanner(version), false, String(version));
});

test("outcome fixture retains verified legacy contracts", () => {
  for (const version of ["2026.11.10", "2026.11.33", "2026.12.6"])
    assert.equal(usesLegacyAgentOutcome(version), true, version);
});

test("outcome fixture keeps extended-stable patch updates on their legacy contract", () => {
  for (const version of ["2026.11.34", "2026.11.35", "2026.11.99", "2026.11.100"])
    assert.equal(usesLegacyAgentOutcome(version), true, version);
});

test("outcome fixture keeps newer and unverified release lines strict", () => {
  for (const version of ["2026.11.9", "2026.11.11", "2026.11.32",
    "2026.12.5", "2026.12.7", "2026.12.13", "2026.12.16", "2026.12.20",
    "2026.12.21-beta.3", "2027.11.34", "2026.11.34-beta.1", "2026.11.34-rc.1",
    "2026.11.034", "2026.11.34suffix", "v2026.11.34", "", undefined])
    assert.equal(usesLegacyAgentOutcome(version), false, String(version));
});
