import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  parseModule, findFunction, exportedName, registrarBindings,
} from "../test-support/sdk-compat/sdk-bundle-fixture.mjs";

const artifacts = JSON.parse(process.env.CLAWSAT_OPENCLAW_ARTIFACTS ?? "[]");
test("SDK fixture parser handles readable and renamed/minified host bindings", {
  skip: artifacts.length ? false : "Needs an installed SDK's Acorn dependency.",
}, () => {
  const { parse } = createRequire(join(artifacts[0], "package.json"))("acorn");
  // Parser regression inputs only, never replacements for real-SDK assertions.
  for (const [stateName, registryName, cacheName, alias] of [
    ["state", "registry", "declaredToolNames", "sanitizeExecApprovalWarningText"],
    ["z", "q", "r", "x"],
  ]) {
    const source = `
      function createPluginRegistrars(${stateName}) {
        const { registry: ${registryName}, reportRegistrationError: err } = ${stateName};
        const ${cacheName} = /* emission comment */ new WeakMap();
        const registerTool = (record, tool, options) => {
          return ${registryName}.tools.push(tool);
        };
        return { registerTool };
      }
      function sanitizeExecApprovalWarningText(text) { return text; }
      export { sanitizeExecApprovalWarningText as ${alias} };
    `;
    const ast = parseModule(source, parse);
    const outer = findFunction(ast, "createPluginRegistrars");
    const state = { registry: { tools: [] }, reportRegistrationError() {} };
    const bindings = registrarBindings(outer, state);
    assert.equal(bindings[stateName], state);
    assert.equal(bindings[registryName], state.registry);
    assert.ok(bindings[cacheName] instanceof WeakMap);
    assert.equal(bindings.err, state.reportRegistrationError);
    const tool = findFunction(ast, "registerTool");
    assert.ok(source.slice(tool.start, tool.end).startsWith("(record, tool, options)"));
    assert.equal(exportedName(ast, "sanitizeExecApprovalWarningText"), alias);
    assert.throws(() => findFunction(ast, "missing"), /exactly one host function/);
    assert.throws(() => exportedName(ast, "missing"), /expected one export/);
  }
  assert.equal(exportedName(parseModule("export function visible() {}", parse), "visible"), "visible");
  assert.throws(() => findFunction(parseModule(
    "function a() { function duplicate() {} } function duplicate() {}", parse),
    "duplicate"), /found 2/);
});
