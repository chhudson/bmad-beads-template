/**
 * Checks of the test harness itself, which must pass before the acceptance suite's failures
 * mean anything. None of these runs the `lanes` command: they show that a test world is what
 * the acceptance tests assume it is, and that the race checker can see a broken lock.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, INITIATIVE, T } from "./support/fixture.ts";
import { World, race } from "./support/world.ts";

test("harness: a fresh world has BMAD's readiness on origin/main", async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const r = await w.bmadReadiness();
  assert.equal(r.folder, INITIATIVE);
  assert.deepEqual(r.ready, [T.contract, T.totals, T.badge]);
  assert.deepEqual(r.blocked, [T.rules]);
});

test("harness: a lane worktree reads the initiative from the owner's personal config; a CI clone has none", async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.lane("a");
  const fromLane = await lane.tickets("next");
  assert.equal(fromLane["folder"], INITIATIVE, "a linked worktree resolves the main checkout's active initiative");

  // Control: with two initiatives and no personal config, BMAD cannot pick one.
  const ci = await w.ci();
  await assert.rejects(ci.tickets("next"), "a CI clone has no active initiative, so tickets.py must fail");
});

test("harness: building, pushing, landing and reverting move BMAD's readiness as spike 2 measured", async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.lane("a");
  await lane.git("switch", "-q", "-c", BRANCH[T.contract]);
  await lane.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });

  // Control: the trap ADR 0001 names. In the lane's own tree, the dependent reads ready.
  const own = await lane.tickets("next", INITIATIVE);
  assert.ok(
    (own["ready_to_start"] as Array<{ ref: string }>).some((r) => r.ref === T.rules),
    "in the lane's own tree 1.2 reads ready once 1.1 is built",
  );

  assert.deepEqual((await w.bmadReadiness()).blocked, [T.rules], "built on a branch: 1.2 waits on origin/main");
  await lane.push();
  assert.deepEqual((await w.bmadReadiness()).blocked, [T.rules], "pushed, not merged: 1.2 waits");
  const landed = await w.squash(BRANCH[T.contract]);
  assert.ok((await w.bmadReadiness()).ready.includes(T.rules), "squash-merged: 1.2 is ready");
  await w.revert(landed);
  assert.deepEqual((await w.bmadReadiness()).blocked, [T.rules], "reverted: 1.2 waits again");
});

test("harness: the shared remote enforces a lease, and the race checker sees a broken lock", async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const machines = await Promise.all(["m1", "m2", "m3", "m4"].map((n) => w.machine(n)));
  const commits = await Promise.all(
    machines.map(async (m) => (await m.git("commit-tree", "HEAD^{tree}", "-m", `claim by ${m.name}`)).trim()),
  );

  // Control: plain forced pushes, no lease, one after another as in spike 1. (Run at once on a
  // local remote, they collide on git's ref lock file instead, which would hide the point.)
  // Every lane "wins", and a correct checker must report four winners.
  const forced = [];
  for (const [i, m] of machines.entries()) {
    forced.push(await m.gitRun("push", "--force", "origin", `${commits[i]}:refs/claims/control`));
  }
  assert.equal(forced.filter((r) => r.code === 0).length, 4, "without a lease, all four pushes succeed");

  // With an empty lease (the ref must not exist), the remote lets exactly one through.
  const leased = await race(
    machines.map((m, i) => () =>
      m.gitRun("push", "--porcelain", "--force-with-lease=refs/claims/leased:", "origin", `${commits[i]}:refs/claims/leased`),
    ),
  );
  assert.equal(leased.filter((r) => r.code === 0).length, 1, "with a lease, exactly one push succeeds");
  assert.equal((await w.remoteClaims()).size, 2, "ls-remote sees both test refs");
});
