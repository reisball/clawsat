import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { posix } from "node:path";
import { test } from "node:test";

const root = new URL("../", import.meta.url);

test("installed guides include every local Markdown destination and valid JSON examples", async () => {
  // npm test provides the JS entry point even when Windows only has npm.cmd.
  const cli = process.env.npm_execpath;
  const args = ["pack", "--dry-run", "--json", "--ignore-scripts"];
  const [pack] = JSON.parse(execFileSync(cli ? process.execPath : "npm", cli ? [cli, ...args] : args, {
    cwd: root, encoding: "utf8", env: { ...process.env, npm_config_offline: "true" },
  }));
  const files = new Set(pack.files.map(({ path }) => path));
  const guides = (await readdir(new URL("docs/", root))).filter(name => name.endsWith(".md"));
  const home = await readFile(new URL("README.md", root), "utf8");
  assert.ok(home.includes("docs/turn-lifecycle.md"));
  assert.ok(home.includes("docs/README.md"));
  for (const path of ["README.md", ...guides.map(name => "docs/" + name)]) {
    assert.ok(files.has(path), `Missing from package: ${path}`);
    const markdown = await readFile(new URL(path, root), "utf8");
    for (const [, target] of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|#)/.test(target)) continue;
      const file = posix.join(posix.dirname(path), target.split("#")[0]);
      assert.ok(files.has(file), `${path} links to missing package file ${file}`);
    }
    for (const [, json] of markdown.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)) {
      assert.doesNotThrow(() => JSON.parse(json), `Invalid JSON example in ${path}`);
    }
  }
});
