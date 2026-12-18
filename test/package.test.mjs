import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// npm's local pack-list calculation: no registry or downloaded artifacts.
test("package includes the turn lifecycle document linked from README", async () => {
  const root = new URL("../", import.meta.url);
  const readme = await readFile(new URL("README.md", root), "utf8");
  assert.ok(readme.includes("docs/turn-lifecycle.md"));
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root, encoding: "utf8", env: { ...process.env, npm_config_offline: "true" },
  }));
  assert.ok(pack.files.some(({ path }) => path === "docs/turn-lifecycle.md"),
    "README's lifecycle link must resolve in the distributed package");
});
