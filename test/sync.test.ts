/**
 * How `lanes` reads origin (`sync` in `src/claims.ts`): into the worktree's own refs only. A
 * clone's `refs/remotes/origin/*` are shared by all its worktrees, so a read that moved them as a
 * side effect would make lanes in different worktrees contend for one ref lock, and would move a
 * person's `origin/main` under them. Not in the conformance suite: this is how bmad-lanes uses git.
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "node:test";
import { expectFailure, expectOk } from "./support/lanes.ts";
import { World } from "./support/world.ts";

const TIMEOUT = { timeout: 120_000 };

test("sync: lanes reads origin into the lane's own refs and leaves the clone's origin/main where it was", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  const elsewhere = await w.machine("elsewhere");
  const before = (await w.owner.git("rev-parse", "refs/remotes/origin/main")).trim();

  await elsewhere.git("-c", "user.name=elsewhere", "-c", "user.email=elsewhere@example.invalid", "commit", "-q", "--allow-empty", "-m", "moved on");
  await elsewhere.git("push", "-q", "--no-verify", "origin", "HEAD:main");
  const moved = await elsewhere.head();
  expectOk(await a.lanes("status"), "status");

  assert.equal((await a.git("rev-parse", "refs/worktree/lanes/main")).trim(), moved, "the lane read origin's new main");
  assert.equal((await w.owner.git("rev-parse", "refs/remotes/origin/main")).trim(), before, "the clone's origin/main did not move");
});

test("sync: a ref lock another git command keeps is not reported as origin unreachable", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  const elsewhere = await w.machine("elsewhere");
  await elsewhere.git("-c", "user.name=elsewhere", "-c", "user.email=elsewhere@example.invalid", "commit", "-q", "--allow-empty", "-m", "moved on");
  await elsewhere.git("push", "-q", "--no-verify", "origin", "HEAD:main");
  // git's own lock on the lane's copy of main, as a process that never finishes would leave it.
  const lock = `${(await a.git("rev-parse", "--path-format=absolute", "--git-path", "refs/worktree/lanes/main")).trim()}.lock`;
  await mkdir(dirname(lock), { recursive: true });
  await writeFile(lock, "");

  const r = await a.lanes("status");
  const failure = expectFailure(r, "error");
  assert.match(failure.message, /another git command in this worktree kept its refs locked through 6 fetches: .*cannot lock ref 'refs\/worktree\/lanes\/main'/);
});
