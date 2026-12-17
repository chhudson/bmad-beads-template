/**
 * `extractChecked` (src/objects.ts), which writes the files lanes runs out of the clone's git store.
 * In CI the gate extracts the plan folder from a pull request's own branch, so a tree may be made
 * by anyone who can push, `git hash-object --literally` included: no write may leave the folder
 * it extracts into (security review of 8c36dd9).
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openLane } from "../src/lane.ts";
import { extractChecked } from "../src/objects.ts";
import { check } from "./support/proc.ts";

const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };

async function git(dir: string, args: string[], input?: string | Buffer): Promise<string> {
  if (input === undefined) return (await check("git", args, { cwd: dir, env: ENV })).trim();
  // Binary input (a tree's raw entries) goes through a file, which proc.ts's text input cannot carry.
  const file = join(dir, "..", `input-${Math.random().toString(36).slice(2)}`);
  await (await import("node:fs/promises")).writeFile(file, input);
  try {
    return (await check("git", [...args, file], { cwd: dir, env: ENV })).trim();
  } finally {
    await rm(file, { force: true });
  }
}

async function blob(dir: string, content: string): Promise<string> {
  return git(dir, ["hash-object", "-w"], content);
}

/** A tree object made of exactly these entries, in this order, written whatever git would say of it. */
async function rawTree(dir: string, entries: Array<[string, string, string]>): Promise<string> {
  const parts = entries.map(([mode, name, oid]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, "hex")]));
  return git(dir, ["hash-object", "-w", "-t", "tree", "--literally"], Buffer.concat(parts));
}

async function world(t: import("node:test").TestContext): Promise<{ repo: string; dest: string; outside: string }> {
  const root = await mkdtemp(join(tmpdir(), "lanes-objects-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  await check("git", ["init", "-q", "-b", "main", repo], { cwd: root, env: ENV });
  return { repo, dest: join(root, "dest"), outside: join(root, "outside.txt") };
}

async function commitWithPlan(repo: string, plan: string): Promise<string> {
  const top = await rawTree(repo, [["40000", "plan", plan]]);
  return git(repo, ["commit-tree", top, "-m", "a plan"]);
}

test("objects: a well-formed tree is written whole, with its modes", async (t) => {
  const { repo, dest } = await world(t);
  const f = await blob(repo, "hello\n");
  const x = await blob(repo, "#!/bin/sh\n");
  const sub = await rawTree(repo, [["100644", "b.txt", f]]);
  const plan = await rawTree(repo, [["100755", "run.sh", x], ["100644", "a.txt", f], ["40000", "sub", sub]]);
  await extractChecked(await openLane(repo), await commitWithPlan(repo, plan), "plan", dest);
  assert.equal(await readFile(join(dest, "plan", "sub", "b.txt"), "utf8"), "hello\n");
  assert.equal((await (await import("node:fs/promises")).stat(join(dest, "plan", "run.sh"))).mode & 0o111, 0o111);
});

test("objects: a tree that names an entry twice is refused, case-folded and normalized as macOS compares", async (t) => {
  const { repo, dest, outside } = await world(t);
  const link = await blob(repo, outside);
  const evil = await blob(repo, "written outside\n");
  for (const [first, second] of [["x", "x"], ["X", "x"], ["\u00e9", "e\u0301"]] as const) {
    const plan = await rawTree(repo, [["120000", first, link], ["100644", second, evil]]);
    await assert.rejects(extractChecked(await openLane(repo), await commitWithPlan(repo, plan), "plan", join(dest, first + second)), /names .* twice/);
    assert.equal(existsSync(outside), false, `"${first}" and "${second}": nothing was written outside`);
  }
});

test("objects: a symlink that points outside the snapshot is refused", async (t) => {
  const { repo, dest, outside } = await world(t);
  for (const target of [outside, "../../outside.txt", "sub/../../../outside.txt"]) {
    const plan = await rawTree(repo, [["120000", "link", await blob(repo, target)]]);
    await assert.rejects(
      extractChecked(await openLane(repo), await commitWithPlan(repo, plan), "plan", join(dest, String(target.length))),
      /points outside/,
      target,
    );
  }
  // Paths are resolved link by link: x/a -> ".." is plan, so b -> "x/a/../.." climbs past the snapshot,
  // though on paper it lands in plan (security review of 9947d6c). A snapshot's links point down only.
  const x = await rawTree(repo, [["120000", "a", await blob(repo, "..")]]);
  const chain = await rawTree(repo, [["120000", "b", await blob(repo, "x/a/../..")], ["40000", "x", x]]);
  await assert.rejects(extractChecked(await openLane(repo), await commitWithPlan(repo, chain), "plan", join(dest, "chain")), /points outside/);
  // One that stays inside is kept, as git archive would keep it.
  const inside = await rawTree(repo, [["100644", "a.txt", await blob(repo, "a\n")], ["120000", "link", await blob(repo, "a.txt")]]);
  await extractChecked(await openLane(repo), await commitWithPlan(repo, inside), "plan", join(dest, "ok"));
  assert.equal(await readFile(join(dest, "ok", "plan", "link"), "utf8"), "a\n");
});
