/**
 * `bmad-lanes lane <name>` and the pre-push guard, in a test world where the owner has installed
 * bmad-lanes and landed it on main.
 */

import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BRANCH, INITIATIVE, T } from "./support/fixture.ts";
import { expectOk } from "./support/lanes.ts";
import { REPO_ROOT } from "./support/paths.ts";
import { run, type RunResult } from "./support/proc.ts";
import { Checkout, World } from "./support/world.ts";

const TIMEOUT = { timeout: 180_000 };

async function bmadLanes(cwd: string, w: World, ...args: string[]): Promise<RunResult & { json: Record<string, unknown> }> {
  const r = await run(process.execPath, [join(REPO_ROOT, "src", "bmad-lanes.ts"), ...args, "--json"], { cwd, env: w.env });
  return { ...r, json: JSON.parse(r.stdout || "{}") as Record<string, unknown> };
}

/** A world whose main has bmad-lanes installed, as the owner would land it. */
async function landed(t: TestContext): Promise<World> {
  const w = await World.create();
  t.after(() => w.dispose());
  const r = await bmadLanes(w.owner.dir, w, "install");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  await w.owner.commitAll("Install bmad-lanes");
  await w.owner.git("push", "-q", "--no-verify", "origin", "main");
  return w;
}

async function laneAt(w: World, name: string): Promise<Checkout> {
  const r = await bmadLanes(w.owner.dir, w, "lane", name);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return new Checkout(w, name, String(r.json["path"]));
}

test("lane: a worktree in .lanes/worktrees, detached at origin/main, that claims and builds", TIMEOUT, async (t) => {
  const w = await landed(t);
  const r = await bmadLanes(w.owner.dir, w, "lane", "agent-x");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(realpathSync(String(r.json["path"])), join(realpathSync(w.owner.dir), ".lanes", "worktrees", "agent-x"));
  assert.match(String(r.json["lane"]), /\/agent-x$/);
  assert.equal(r.json["initiative"], INITIATIVE, "BMAD finds the initiative through the main checkout's config");
  assert.deepEqual(r.json["notes"], []);

  const lane = new Checkout(w, "agent-x", String(r.json["path"]));
  assert.equal(await lane.head(), (await w.owner.git("rev-parse", "origin/main")).trim());
  assert.equal(await lane.branch(), null, "detached: the claim picks the branch");
  assert.equal((await w.owner.git("status", "--porcelain")).trim(), "", "the main checkout does not list the lane");

  const claimed = expectOk(await lane.lanes("claim", T.totals), "claim");
  assert.match(claimed.lane.id, /\/agent-x$/);
  assert.equal(await lane.branch(), BRANCH[T.totals]);
  await lane.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  expectOk(await lane.lanes("land"), "land");
});

test("lane: refuses a name in use, a bad name, and a main without bmad-lanes", TIMEOUT, async (t) => {
  const w = await landed(t);
  await laneAt(w, "agent-x");
  const again = await bmadLanes(w.owner.dir, w, "lane", "agent-x");
  assert.equal(again.code, 1);
  assert.match(String(again.json["message"]), /exists already/);
  assert.equal((await bmadLanes(w.owner.dir, w, "lane", "../escape")).code, 1);
  assert.equal(existsSync(join(w.owner.dir, ".lanes", "escape")), false);

  const bare = await World.create();
  t.after(() => bare.dispose());
  const early = await bmadLanes(bare.owner.dir, bare, "lane", "agent-x");
  assert.equal(early.code, 1);
  assert.match(String(early.json["message"]), /not on origin\/main yet/);
});

test("pre-push guard: refuses pushes to main and to claims, from any worktree of the clone; lanes still works", TIMEOUT, async (t) => {
  const w = await landed(t);
  const lane = await laneAt(w, "agent-x");
  const tip = await lane.head();
  // A push with nothing to update never asks the hook, so each push below carries a new commit.
  await lane.write("notes.txt", "a change\n");
  await lane.commitAll("A change made straight on main's line");
  await w.owner.write("owner.txt", "the owner's change\n");
  await w.owner.commitAll("The owner's change");

  const toMain = await lane.gitRun("push", "origin", "HEAD:refs/heads/main");
  assert.notEqual(toMain.code, 0, "a push to main is refused");
  assert.match(toMain.stderr, /bmad-lanes: not pushing to main/);
  const toClaims = await lane.gitRun("push", "origin", "HEAD:refs/claims/initiative-shop/9.9");
  assert.notEqual(toClaims.code, 0, "a push to a claim ref is refused");
  assert.match(toClaims.stderr, /only lanes writes claims/i);
  const fromOwner = await w.owner.gitRun("push", "origin", "main");
  assert.notEqual(fromOwner.code, 0, "the main checkout is guarded too");
  assert.equal((await w.owner.git("ls-remote", "origin", "refs/heads/main")).split("\t")[0], tip, "main did not move");

  // lanes pushes claims with --no-verify and branches that are not main.
  await lane.git("reset", "-q", "--hard", tip);
  expectOk(await lane.lanes("claim", T.badge), "claim");
  await lane.build(T.badge, { "app/cart.ts": 'export const cartLabel = "Cart (badge)";\n' });
  expectOk(await lane.lanes("land"), "land");

  const forced = await lane.gitRun("push", "--no-verify", "origin", "HEAD:refs/heads/main");
  assert.equal(forced.code, 0, "--no-verify is the deliberate way past it");
});

test("pre-push guard: never runs a script a branch carries, so a checked-out branch cannot change it", TIMEOUT, async (t) => {
  const w = await landed(t);
  const lane = await laneAt(w, "agent-x");
  // A branch whose .lanes/pre-push would run anything, and wave every push through.
  const marker = join(w.root, "branch-hook-ran");
  await lane.git("switch", "-q", "-c", "someone/else");
  await lane.write(".lanes/pre-push", `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 0\n`);
  await lane.git("update-index", "--add", "--chmod=+x", ".lanes/pre-push");
  await lane.commitAll("A pre-push of the branch's own");
  await (await import("node:fs/promises")).chmod(join(lane.dir, ".lanes", "pre-push"), 0o755);

  const toMain = await lane.gitRun("push", "origin", "HEAD:refs/heads/main");
  assert.equal(existsSync(marker), false, "the branch's script did not run");
  assert.notEqual(toMain.code, 0, "and the guard bmad-lanes wrote still refused the push to main");
});

test("pre-push guard: a pre-push hook bmad-lanes did not write is left alone, with a note", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const hooks = join(w.owner.dir, ".git", "hooks");
  const theirs = "#!/bin/sh\necho their hook\n";
  await writeFile(join(hooks, "pre-push"), theirs, { mode: 0o755 });
  const r = await bmadLanes(w.owner.dir, w, "install");
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(await readFile(join(hooks, "pre-push"), "utf8"), theirs);
  assert.ok((r.json["notes"] as string[]).some((n) => n.includes("bmad-lanes/pre-push")), JSON.stringify(r.json["notes"]));

  await w.owner.git("config", "core.hooksPath", ".husky");
  const custom = await bmadLanes(w.owner.dir, w, "install");
  assert.ok((custom.json["notes"] as string[]).some((n) => n.includes("core.hooksPath") || n.includes(".husky")), JSON.stringify(custom.json["notes"]));
  assert.equal(existsSync(join(w.owner.dir, ".husky", "pre-push")), false, "hooks kept elsewhere are not touched");
});
