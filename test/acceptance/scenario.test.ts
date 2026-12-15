/**
 * The acceptance scenario of #87, end to end: two agent lanes and one human, a dependency pair,
 * an agent killed mid-claim, and two landings that conflict. It touches objectives 1 to 5 and 8
 * in one story; the other files in this folder check each objective more closely.
 *
 *   agent-a  a lane on the owner's machine. Claims 1.1 and is killed before building it. Later,
 *            a new session in the same lane claims 1.2 once 1.1 has landed.
 *   agent-b  a lane on the owner's machine. Builds 2.1, then takes over the dead agent's 1.1.
 *   human    a person on another machine. Builds 2.2, which edits the same line as 2.1.
 *   owner    merges pull requests, one at a time, only when the gate passes.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { StatusOutput } from "../../src/contract.ts";
import { BRANCH, T } from "../support/fixture.ts";
import { expectOk, expectRefused } from "../support/lanes.ts";
import { sleep } from "../support/proc.ts";
import { claimOf, failing, live, refsOf, short, storyOf } from "../support/views.ts";
import { World } from "../support/world.ts";

test("the #87 acceptance scenario", { timeout: 300_000 }, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const agentA = await w.lane("agent-a");
  const agentB = await w.lane("agent-b");
  const human = await w.machine("human");
  const everyone = [agentA, agentB, human];

  // 1. One plan: everyone reads the same readiness from origin/main.
  for (const c of everyone) {
    const r = expectOk(await c.lanes("ready"), "ready");
    assert.deepEqual(refsOf(r.ready), [T.contract, T.totals, T.badge], `${c.name} reads BMAD's readiness`);
    assert.deepEqual(refsOf(r.blocked), [T.rules]);
  }

  // 2. Three lanes claim three tickets. agent-a is an agent session that renews its claim.
  const sessionA = await agentA.startAgent(T.contract, 3, 500);
  t.after(() => sessionA.kill());
  const claimB = expectOk(await agentB.lanes("claim", T.totals), "claim");
  const claimH = expectOk(await human.lanes("claim", T.badge), "claim");
  const lanesNow = [sessionA.claim.lane, claimB.lane, claimH.lane];
  assert.deepEqual(lanesNow.map((l) => short(l.id)), ["agent-a", "agent-b", "human"], "each lane is named for its worktree");
  assert.equal(new Set(lanesNow.map((l) => l.port)).size, 3, "each live lane gets its own port");
  assert.equal(await agentA.branch(), BRANCH[T.contract]);
  assert.equal(await agentB.branch(), BRANCH[T.totals]);
  assert.equal(await human.branch(), BRANCH[T.badge]);

  // agent-a's session renews as we read, so compare holders, not generations.
  const holders = (s: StatusOutput) => live(s).map((c) => `${c.ticket} ${c.lane} ${c.state} ${c.branch}`).sort();
  const views = await Promise.all(everyone.map(async (c) => holders(expectOk(await c.lanes("status"), "status"))));
  assert.equal(views[0]?.length, 3, "three live claims");
  assert.deepEqual(views[1], views[0], "agent-b sees what agent-a sees");
  assert.deepEqual(views[2], views[0], "the human sees what agent-a sees");

  const none = expectOk(await human.lanes("ready"), "ready");
  assert.deepEqual(refsOf(none.ready), [], "every ready ticket is claimed");
  assert.deepEqual(refsOf(none.claimed), [T.contract, T.totals, T.badge]);

  // The owner, looking for work, can take neither the held ticket nor its dependent.
  assert.match(expectRefused(await w.owner.lanes("claim", T.contract), "claim", "held").holder?.lane ?? "", /\/agent-a$/);
  expectRefused(await w.owner.lanes("claim", T.rules), "claim", "not-ready");

  // 3. agent-a is killed mid-claim. Its claim outlives it by at most one lease, then frees itself.
  await sleep(1_500);
  await sessionA.kill();
  expectRefused(await w.owner.lanes("claim", T.contract), "claim", "held");
  await sleep(4_000);
  const afterDeath = expectOk(await agentB.lanes("status"), "status");
  assert.equal(claimOf(afterDeath, T.contract)?.state, "expired", "nobody cleared it by hand");
  assert.ok(refsOf(expectOk(await agentB.lanes("ready"), "ready").ready).includes(T.contract), "1.1 is ready again");

  // 4. Two landings that conflict: 2.1 and 2.2 change the same line of app/cart.ts.
  await agentB.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  await human.build(T.badge, { "app/cart.ts": 'export const cartLabel = "Cart (badge)";\n' });
  expectOk(await agentB.lanes("land"), "land");
  expectOk(await human.lanes("land"), "land");
  const waiting = live(expectOk(await w.owner.lanes("status"), "status")).filter((c) => c.state === "landing");
  assert.deepEqual(waiting.map((c) => c.ticket).sort(), [T.totals, T.badge], "both wait to land");

  await w.merge(BRANCH[T.badge]);
  const stale = expectRefused(await w.gate(BRANCH[T.totals]), "gate", "gate");
  assert.deepEqual(failing(stale.checks), ["up-to-date"], "2.1 must take 2.2 in before it lands");

  await agentB.git("fetch", "-q", "origin");
  const merged = await agentB.gitRun("-c", "user.name=agent-b", "-c", "user.email=agent-b@example.invalid", "merge", "--no-edit", "origin/main");
  assert.notEqual(merged.code, 0, "the two landings conflict");
  const conflicted = (await agentB.git("diff", "--name-only", "--diff-filter=U")).trim().split("\n");
  assert.deepEqual(conflicted, ["app/cart.ts"], "the conflict is in the code only, never in a tracking file");
  await agentB.write("app/cart.ts", 'export const cartLabel = "Cart (totals, badge)";\n');
  await agentB.commitAll("Take in 2.2");
  await agentB.push();
  await w.merge(BRANCH[T.totals]);
  assert.equal(await w.owner.read("app/cart.ts"), 'export const cartLabel = "Cart (totals, badge)";\n');

  // 5. agent-b takes over the dead agent's ticket and lands it; the dependency pair unblocks.
  const takeover = expectOk(await agentB.lanes("claim", T.contract), "claim");
  assert.equal(short(takeover.takeover?.from ?? ""), "agent-a");
  assert.equal(await agentB.branch(), BRANCH[T.contract]);
  await agentB.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  expectOk(await agentB.lanes("land"), "land");
  expectRefused(await w.owner.lanes("claim", T.rules), "claim", "not-ready");
  await w.merge(BRANCH[T.contract]);

  // 6. A new session in agent-a's lane picks up the dependent, which is ready now.
  const rules = expectOk(await agentA.lanes("claim", T.rules), "claim");
  assert.equal(rules.lane.port, sessionA.claim.lane.port, "the same lane keeps its port");
  await agentA.build(T.rules, { "app/rules.ts": "export const rules = [];\n" });
  expectOk(await agentA.lanes("land"), "land");
  await w.merge(BRANCH[T.rules]);

  // 7. Everything landed: nothing ready, nothing blocked, nothing held, all four built on main.
  const end = expectOk(await human.lanes("ready"), "ready");
  assert.deepEqual([refsOf(end.ready), refsOf(end.claimed), refsOf(end.blocked)], [[], [], []]);
  assert.deepEqual((await w.bmadReadiness()).inProgress, [T.contract, T.rules, T.totals, T.badge].sort());
  assert.deepEqual(live(expectOk(await w.owner.lanes("status"), "status")), []);

  // 8. Evidence: the claim log tells the same story, and every event names its lane.
  const events = expectOk(await w.owner.lanes("events"), "events").events;
  assert.deepEqual(storyOf(events, T.contract), ["claim agent-a", "renew agent-a", "takeover agent-b from agent-a", "land agent-b"]);
  assert.deepEqual(storyOf(events, T.totals), ["claim agent-b", "land agent-b"]);
  assert.deepEqual(storyOf(events, T.badge), ["claim human", "land human"]);
  assert.deepEqual(storyOf(events, T.rules), ["claim agent-a", "land agent-a"]);
  for (const ticket of Object.values(T)) {
    const mine = events.filter((e) => e.ticket === ticket);
    mine.forEach((e, i) => {
      if (i === 0) return;
      const prev = mine[i - 1]!;
      assert.equal(e.generation, prev.generation + 1, `${ticket}: generations count every change`);
      assert.ok(Date.parse(e.at) >= Date.parse(prev.at), `${ticket}: events are in time order`);
    });
  }
});
