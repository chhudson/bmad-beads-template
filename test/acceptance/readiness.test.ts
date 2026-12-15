/**
 * #87 objectives 1 and 3: one plan, and honest readiness.
 *
 * ADR 0001: readiness is BMAD's own `tickets.py next`, run in a linked worktree detached at a
 * freshly fetched origin/main, minus tickets with a live claim. A ticket is ready only when its
 * prerequisites have landed. Spike 2 measured the sequence these tests replay through `lanes`.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, INITIATIVE, T } from "../support/fixture.ts";
import { expectFailure, expectOk, expectRefused } from "../support/lanes.ts";
import { claimOf, live, refsOf, until } from "../support/views.ts";
import { World, type Checkout } from "../support/world.ts";

const TIMEOUT = { timeout: 180_000 };

async function ready(c: Checkout, ...args: string[]) {
  return expectOk(await c.lanes("ready", ...args), "ready");
}

test("readiness: lanes ready is BMAD's ready_to_start on origin/main, minus live claims", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);
  const human = await w.machine("human");

  const bmad = await w.bmadReadiness();
  const before = await ready(a);
  assert.equal(before.initiative, INITIATIVE);
  assert.equal(before.main, (await w.owner.git("rev-parse", "origin/main")).trim(), "read from origin/main");
  assert.deepEqual(refsOf(before.ready), bmad.ready);
  assert.deepEqual(refsOf(before.blocked), bmad.blocked);
  const contract = before.ready.find((x) => x.ticket === T.contract);
  assert.equal(contract?.title, "Pricing contract");
  assert.equal(contract?.epic, "epic-pricing");

  expectOk(await a.lanes("claim", T.contract), "claim");
  expectOk(await human.lanes("claim", T.badge), "claim");

  for (const observer of [b, human]) {
    const after = await ready(observer);
    assert.deepEqual(refsOf(after.ready), [T.totals], `${observer.name}: BMAD's three, minus the two claimed`);
    assert.deepEqual(refsOf(after.claimed), [T.contract, T.badge].sort());
    assert.match(after.claimed.find((x) => x.ticket === T.contract)?.claim.lane ?? "", /\/agent-a$/);
    assert.deepEqual(refsOf(after.blocked), [T.rules]);
  }
});

test("readiness: a lane reads the active initiative from the main checkout's config; CI must name it", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.lane("agent-a");
  assert.equal((await ready(lane)).initiative, INITIATIVE, "a lane worktree has no config of its own");

  const ci = await w.ci();
  expectFailure(await ci.lanes("ready"), "error");
  assert.equal((await ready(ci, "--initiative", INITIATIVE)).initiative, INITIATIVE);
});

test("readiness: a dependent is ready only once its prerequisite has landed (spike 2's sequence)", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);
  const waits = async (c: Checkout, why: string) => {
    const r = await ready(c);
    assert.ok(!refsOf(r.ready).includes(T.rules) && refsOf(r.blocked).includes(T.rules), `1.2 waits: ${why} (${c.name})`);
  };

  expectOk(await a.lanes("claim", T.contract), "claim");
  expectRefused(await b.lanes("claim", T.rules), "claim", "not-ready");

  await a.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  await waits(a, "1.1 is built on its branch, read from that lane's own worktree");
  await waits(b, "1.1 is built on its branch");
  await a.push();
  await waits(b, "1.1's branch is pushed, not merged");

  const landing = expectOk(await a.lanes("land"), "land");
  assert.equal(landing.claim.state, "landing");
  assert.equal(landing.head, await a.head(), "land pushes the lane's head");
  assert.equal(landing.host.adapter, "none", "LANES_HOST=none: no host operations");
  const pushed = (await w.owner.git("ls-remote", "origin", `refs/heads/${BRANCH[T.contract]}`)).split("\t")[0];
  assert.equal(pushed, landing.head, "the lane's branch on the shared remote is at its head");
  assert.ok(!refsOf((await ready(b)).ready).includes(T.contract), "1.1 waiting to land is nobody else's to start");
  await waits(b, "1.1 waits to land");

  const landed = await w.merge(BRANCH[T.contract]);
  assert.ok(refsOf((await ready(b)).ready).includes(T.rules), "1.1 landed: 1.2 is ready");
  assert.equal(live(expectOk(await b.lanes("status"), "status")).length, 0, "a landed ticket holds no live claim");

  const reverted = await w.revert(landed);
  await waits(b, "1.1's landing was reverted");
  await w.revert(reverted);
  assert.ok(refsOf((await ready(b)).ready).includes(T.rules), "the revert was reverted: 1.2 is ready again");
  expectOk(await b.lanes("claim", T.rules), "claim");
});

test("readiness: a ticket waiting to land stays claimed after its lane's lease would have run out", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);

  const claimedAt = Date.now();
  expectOk(await a.lanes("claim", T.totals, "--ttl", "8"), "claim");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  expectOk(await a.lanes("land"), "land");
  await until(claimedAt + 9_000);

  const status = expectOk(await b.lanes("status"), "status");
  assert.equal(claimOf(status, T.totals)?.state, "landing", "the lease no longer applies once the lane has asked to land");
  assert.ok(!refsOf((await ready(b)).ready).includes(T.totals), "2.1 is not ready for anyone else");
  assert.equal(expectRefused(await b.lanes("claim", T.totals), "claim", "held").holder?.state, "landing");

  await w.merge(BRANCH[T.totals]);
  assert.ok(!refsOf((await ready(b)).ready).includes(T.totals), "landed: 2.1 is built on main, not ready");
  assert.equal(live(expectOk(await b.lanes("status"), "status")).length, 0);
});
