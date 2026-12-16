/**
 * The npm package as it will be published: packed, installed the way the gate's workflow installs
 * it (into a folder of its own, scripts off), and run from there. Node will not strip types under
 * node_modules, so this is what shows the build step works.
 */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CONTRACT_VERSION } from "../src/contract.ts";
import { VERSION } from "../src/package-info.ts";
import { REPO_ROOT } from "./support/paths.ts";
import { check, run } from "./support/proc.ts";
import { World } from "./support/world.ts";

test("package: packed, installed and run from node_modules", { timeout: 180_000 }, async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "lanes-pack-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const packed = JSON.parse(await check("npm", ["pack", "--json", "--pack-destination", tmp], { cwd: REPO_ROOT })) as Array<{
    filename: string;
    files: Array<{ path: string }>;
  }>;
  const files = packed[0]?.files.map((f) => f.path) ?? [];
  for (const want of ["dist/cli.js", "dist/bmad-lanes.js", "dist/contract.d.ts", "assets/lanes.sh", "assets/agents-section.md", "assets/github/workflows/lanes-gate.yml", "assets/bmad-rules.toml", "assets/gitattributes", "assets/gitignore", "assets/pre-push", "package.json", "LICENSE"]) {
    assert.ok(files.includes(want), `the package has ${want}`);
  }
  assert.ok(!files.some((f) => f.startsWith("src/") || f.startsWith("test/")), "no sources or tests in the package");

  // As the gate's workflow does: its own prefix, no save, no scripts. Offline: it has no dependencies.
  const prefix = join(tmp, "bmad-lanes");
  await check(
    "npm",
    ["install", "--offline", "--no-save", "--no-audit", "--no-fund", "--ignore-scripts", "--prefix", prefix, join(tmp, packed[0]!.filename)],
    { cwd: tmp },
  );
  const bin = (name: string) => join(prefix, "node_modules", ".bin", name);

  const caps = JSON.parse(await check(bin("lanes"), ["capabilities"], { cwd: tmp })) as { contract: number; verbs: string[] };
  assert.equal(caps.contract, CONTRACT_VERSION);
  assert.equal(caps.verbs.length, 9);
  assert.equal((await check(bin("bmad-lanes"), ["--version"], { cwd: tmp })).trim(), VERSION);

  // The installed copy finds its own assets.
  const w = await World.create();
  t.after(() => w.dispose());
  const r = await run(bin("bmad-lanes"), ["install", "--dry-run", "--json"], { cwd: w.owner.dir, env: w.env });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const planned = (JSON.parse(r.stdout) as { changes: Array<{ action: string }> }).changes.map((c) => c.action);
  assert.deepEqual(planned, Array(9).fill("create"), "six owned files and sections, the manifest, and this clone's guard and hook");
});
