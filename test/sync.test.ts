/**
 * How `lanes` reads origin (`sync` in `src/claims.ts`): into the worktree's own refs only. A
 * clone's `refs/remotes/origin/*` are shared by all its worktrees, so a read that moved them as a
 * side effect would make lanes in different worktrees contend for one ref lock, and would move a
 * person's `origin/main` under them. Not in the conformance suite: this is how bmad-lanes uses git.
 */
import assert from "node:assert/strict";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BRANCH, T } from "./support/fixture.ts";
import { expectFailure, expectOk, expectRefused } from "./support/lanes.ts";
import { World, type Checkout } from "./support/world.ts";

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

/** git's own lock on one of the lane's refs, as a process that never finishes would leave it. */
async function lockRef(c: Checkout, ref: string): Promise<string> {
  const lock = `${(await c.git("rev-parse", "--path-format=absolute", "--git-path", ref)).trim()}.lock`;
  await mkdir(dirname(lock), { recursive: true });
  await writeFile(lock, "");
  return lock;
}

/** agent-a claims the contract ticket for a second, builds it and pushes its branch; the claim then lapses. */
async function lapsedWithBranch(w: World): Promise<{ a: Checkout; b: Checkout; branch: string; pushed: string }> {
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);
  expectOk(await a.lanes("claim", T.contract, "--ttl", "1"), "claim");
  const pushed = await a.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  await a.push();
  await sleep(1_500);
  return { a, b, branch: BRANCH[T.contract], pushed };
}

test("claim: a takeover starts from origin's copy of the branch, read into the lane's own refs; the clone's origin/<branch> stays put (#108)", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const { b, branch, pushed } = await lapsedWithBranch(w);
  assert.equal((await w.owner.git("rev-parse", `refs/remotes/origin/${branch}`)).trim(), pushed, "the push set the clone's origin/<branch>");

  // The lapsed lane's work went on from another machine.
  const elsewhere = await w.machine("elsewhere");
  await elsewhere.git("checkout", "-q", branch);
  await elsewhere.git("-c", "user.name=elsewhere", "-c", "user.email=elsewhere@example.invalid", "commit", "-q", "--allow-empty", "-m", "more work");
  await elsewhere.git("push", "-q", "--no-verify", "origin", `HEAD:${branch}`);
  const latest = await elsewhere.head();

  const taken = expectOk(await b.lanes("claim", T.contract), "claim");
  assert.ok(taken.takeover, "a takeover");
  assert.equal(await b.head(), latest, "the lane starts from origin's copy of the branch");
  assert.equal((await w.owner.git("rev-parse", `refs/remotes/origin/${branch}`)).trim(), pushed, "the clone's origin/<branch> did not move");
});

test("claim: a fetch of the ticket's branch that fails is not read as 'not on origin', and takes nothing (#108)", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const { b, pushed } = await lapsedWithBranch(w);
  // 1.2.1 read any failure of this fetch as "the branch is not on origin", and started the lane
  // from main without a word, leaving the lapsed lane's pushed work behind.
  const lock = await lockRef(b, "refs/worktree/lanes/start");

  const failure = expectFailure(await b.lanes("claim", T.contract), "error");
  assert.match(failure.message, /kept its refs locked/, failure.message);
  expectRefused(await b.lanes("heartbeat"), "heartbeat", "no-claim");

  await rm(lock);
  expectOk(await b.lanes("claim", T.contract), "claim");
  assert.equal(await b.head(), pushed, "once the fetch works, the lane starts from the pushed branch");
});

test("claim: a ticket's first claim works where git speaks another language (#108)", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  // lanes tells "origin has no such branch" from a failure by git's English words. Apple's git and
  // many CI images carry no translations, so this git stands in for one that does: it says those
  // words in German, as git's po/de.po has them, unless it is asked for the C locale.
  const real = (await a.git("--exec-path")).trim();
  const bin = join(w.root, "translated");
  await mkdir(bin);
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
if [ "$LC_ALL" = C ]; then exec "${real}/git" "$@"; fi
err=$(mktemp)
"${real}/git" "$@" 2>"$err"
code=$?
sed "s/couldn't find remote ref \\(.*\\)/Konnte Remote-Referenz \\1 nicht finden./" "$err" >&2
rm -f "$err"
exit $code
`,
  );
  await chmod(join(bin, "git"), 0o755);
  w.env["PATH"] = `${bin}${delimiter}${w.env["PATH"] ?? process.env["PATH"] ?? ""}`;
  const missing = await a.gitRun("fetch", "origin", "refs/heads/no-such-branch");
  assert.match(missing.stderr, /Konnte Remote-Referenz refs\/heads\/no-such-branch nicht finden/, "the stand-in translates");

  expectOk(await a.lanes("claim", T.contract), "claim");
  assert.equal(await a.branch(), BRANCH[T.contract]);
});
