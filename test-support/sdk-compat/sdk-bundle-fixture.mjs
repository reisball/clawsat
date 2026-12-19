import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// No public SDK export exposes the host registrar or approval-resolution notifier.
// Parse the installed host code, retaining its original bodies. Never pin emitted
// variable names, hash filenames, chunk prefixes, whitespace or .js/.mjs layout.
// Acorn is the host's own dependency (including the declared 2026.11.10 floor).
export function parseModule(source, parse) {
  return parse(source, { ecmaVersion: "latest", sourceType: "module" });
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (typeof node.type === "string") visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit);
    else if (value && typeof value === "object") walk(value, visit);
  }
}

export function findFunction(ast, name) {
  const found = [];
  walk(ast, node => {
    if (node.type === "FunctionDeclaration" && node.id?.name === name) found.push(node);
    if (node.type === "VariableDeclarator" && node.id?.name === name &&
        ["ArrowFunctionExpression", "FunctionExpression"].includes(node.init?.type)) found.push(node.init);
  });
  assert.equal(found.length, 1, `expected exactly one host function ${name}, found ${found.length}`);
  return found[0];
}

export function exportedName(ast, localName) {
  const names = ast.body.filter(node => node.type === "ExportNamedDeclaration")
    .flatMap(node => node.specifiers)
    .filter(node => node.local.name === localName).map(node => node.exported.name);
  // Unminified emitted modules can export a function declaration directly.
  if (ast.body.some(node => node.type === "ExportNamedDeclaration" &&
      node.declaration?.id?.name === localName)) names.push(localName);
  assert.equal(names.length, 1, `expected one export for ${localName}`);
  return names[0];
}

// Only bind the registrar's explicit host state and per-registrar WeakMap.
// Unrecognized new dependencies are ReferenceErrors, not guessed fake services.
export function registrarBindings(outer, state) {
  assert.equal(outer.params.length, 1, "registrar state parameter");
  const bindings = { [outer.params[0].name]: state };
  for (const statement of outer.body.body) {
    if (statement.type !== "VariableDeclaration") continue;
    for (const declaration of statement.declarations) {
      if (declaration.id.type === "ObjectPattern" &&
          declaration.init?.name === outer.params[0].name) {
        for (const property of declaration.id.properties) {
          assert.equal(property.type, "Property", "explicit registrar state property");
          assert.equal(property.value.type, "Identifier", "simple registrar state binding");
          if (Object.hasOwn(state, property.key.name))
            bindings[property.value.name] = state[property.key.name];
        }
      } else if (declaration.id.type === "Identifier" &&
          declaration.init?.type === "NewExpression" && declaration.init.callee.name === "WeakMap") {
        bindings[declaration.id.name] = new WeakMap();
      }
    }
  }
  return bindings;
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => entry.isDirectory() ? filesUnder(join(dir, entry.name)) :
      /\.(?:mjs|js)$/.test(entry.name) ? [join(dir, entry.name)] : []);
}

export async function loadSdkInternals(artifact) {
  const require = createRequire(join(artifact, "package.json"));
  const { parse } = require("acorn");
  const files = filesUnder(join(artifact, "dist"));
  const cache = new Map();
  function locate(name) {
    const matches = [];
    for (const file of files) {
      let source = cache.get(file);
      if (source === undefined) { source = readFileSync(file, "utf8"); cache.set(file, source); }
      // Cheap prefilter, then exact AST identity. No minified argument assumptions.
      if (!source.includes(name) || !new RegExp(`(?:function\\s+|(?:const|let|var)\\s+)` + name + `\\s*[=(]`).test(source)) continue;
      const ast = parseModule(source, parse);
      let node;
      try { node = findFunction(ast, name); } catch (error) {
        if (error.actual === 0) continue;
        throw error;
      }
      matches.push({ source, ast, node, file });
    }
    assert.ok(matches.length, `installed SDK has no host function ${name}`);
    // Duplicate chunks are allowed only when the selected function is identical.
    assert.equal(new Set(matches.map(({ source, node }) => source.slice(node.start, node.end))).size,
      1, `ambiguous host implementations of ${name}`);
    return matches[0];
  }
  const register = locate("createPluginRegistrars");
  const tool = findFunction(register.ast, "registerTool");
  const names = ["normalizePluginToolContractNames", "normalizePluginToolNames"]
    .map(name => {
      const match = locate(name);
      return match.source.slice(match.node.start, match.node.end);
    }).join("\n");
  function registrar(tools, errors) {
    const bindings = registrarBindings(register.node, {
      registry: { tools },
      reportRegistrationError: (_record, error) => errors.push(error),
      createRegistration: (_record, payload) => payload,
      pluginsWithChannelRegistrationConflict: new Set(),
      registryParams: { pushDiagnostic() {} },
    });
    // These are isolation boundaries, not implementations of the assertions:
    // no loaded plugin instance, distributed tool, or schema diagnostic is needed.
    Object.assign(bindings, {
      getPluginInstance: () => undefined,
      inspectOpenDictionaryToolSchemas: () => [],
      recordPluginLoadDiagnostic() {},
      hasHostDistributedToolEntry: () => false,
    });
    return new Function(...Object.keys(bindings),
      names + "\nreturn (" + register.source.slice(tool.start, tool.end) + ");")(...Object.values(bindings));
  }
  async function importNamed(name) {
    const match = locate(name);
    return (await import(pathToFileURL(match.file).href))[exportedName(match.ast, name)];
  }
  const sanitize = await importNamed("sanitizeExecApprovalWarningText");
  const exceedsLimit = await importNamed("exceedsApprovalTextLimit");
  assert.equal(typeof sanitize, "function", "actual host approval sanitizer");
  assert.equal(typeof exceedsLimit, "function", "actual host codepoint limit");
  const notifier = locate("notifyPluginApprovalResolution");
  const notify = new Function("log", "return (" +
    notifier.source.slice(notifier.node.start, notifier.node.end) + ");")({
      warn(error) { throw Error(error); },
    });
  return { registrar, sanitize, exceedsLimit, notify };
}
