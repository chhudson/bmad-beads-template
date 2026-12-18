/**
 * #87 objective 2, atomic claims: two actors on any machine can never hold the same ticket, and
 * a claim whose holder disappears is released without a person stepping in.
 *
 * ADR 0001: a claim is `refs/claims/<ticket>` on the shared remote, changed only with an explicit
 * lease; an expired claim is taken over at claim time; claiming fails closed. Spike 1 measured
 * the race on github.com (70 of 70). These tests run it through `lanes` against a local remote,
 * which enforces the lease the same way.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, T } from "../support/fixture.ts";
import { expectFailure, expectOk, expectRefused, explain, spawnLanes } from "../support/lanes.ts";
import { sleep } from "../support/proc.ts";
import { claimOf, live, storyOf } from "../support/views.ts";
import { World, race } from "../support/world.ts";

const TIMEOUT = { timeout: 180_000 };

test("claims: four lanes on four machines race for one ticket and exactly one wins, ten times over", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const machines = await Promise.all(["m1", "m2", "m3", "m4"].map((n) => w.machine(n)));
  let lastGeneration = 0;

  for (let trial = 1; trial <= 10; trial++) {
    const before = await Promise.all(machines.map((m) => m.branch()));
    const results = await race(machines.map((m) => () => m.lanes("claim", T.totals)));
    const winners = results.filter((r) => r.code === 0);
    assert.equal(winners.length, 1, `trial ${trial}: exactly one winner, got ${winners.length}\n  ${results.map(explain).join("\n  ")}`);

    const winner = machines[results.findIndex((r) => r.code === 0)];
    assert.ok(winner);
    const won = expectOk(winners[0]!, "claim");
    assert.match(won.lane.id, new RegExp(`/${winner.name}$`), "the lane id ends with the worktree name");
    assert.ok(won.claim.generation > lastGeneration, `trial ${trial}: the generation only goes up`);
    lastGeneration = won.claim.generation;
    assert.equal(await winner.branch(), BRANCH[T.totals], "the winner is on the ticket's lane branch");

    for (const [i, r] of results.entries()) {
      if (r.code === 0) continue;
      const refusal = expectRefused(r, "claim", "held");
      assert.equal(refusal.holder?.lane, won.lane.id, `trial ${trial}: a loser names the winner as holder`);
      assert.equal(await machines[i]!.branch(), before[i], "a refused claim leaves the lane as it was");
    }

    const status = expectOk(await w.owner.lanes("status"), "status");
    assert.equal(claimOf(status, T.totals)?.lane, won.lane.id, "a fifth observer sees the winner");
    assert.equal((await w.remoteClaims()).size, 1, "one claim ref on the shared remote");

    const released = expectOk(await winner.lanes("release"), "release");
    assert.equal(released.released.ticket, T.totals);
    lastGeneration = released.released.generation;
    assert.equal(live(expectOk(await w.owner.lanes("status"), "status")).length, 0, "released: no live claim");
  }
});

test("claims: after the holder's lease runs out, three lanes race to take over and exactly one wins", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [first, ...others] = await Promise.all(["m0", "m1", "m2", "m3"].map((n) => w.machine(n)));
  assert.ok(first);
  const held = expectOk(await first.lanes("claim", T.totals, "--ttl", "2"), "claim");
  await sleep(3_000);

  const results = await race(others.map((m) => () => m.lanes("claim", T.totals)));
  const winners = results.filter((r) => r.code === 0);
  assert.equal(winners.length, 1, `exactly one takeover, got ${winners.length}\n  ${results.map(explain).join("\n  ")}`);
  const won = expectOk(winners[0]!, "claim");
  assert.equal(won.takeover?.from, held.lane.id, "the takeover names the lane whose claim expired");
  for (const r of results.filter((x) => x.code !== 0)) {
    assert.equal(expectRefused(r, "claim", "held").holder?.lane, won.lane.id);
  }

  // The lane whose claim was taken cannot renew or release it any more.
  expectRefused(await first.lanes("heartbeat"), "heartbeat", "lost");
  expectRefused(await first.lanes("release"), "release", "lost");
  assert.equal(claimOf(expectOk(await w.owner.lanes("status"), "status"), T.totals)?.lane, won.lane.id);
});

test("claims: two renewals from the same lane at once both succeed; only another lane's claim is lost", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals, "--ttl", "3"), "claim");
  // An agent renewing at a step while its session's hook renews in the background. Each round
  // waits past a third of the 3-second lease, so both calls find the claim due for renewal and
  // race to write it (ADR 0005).
  let written = 0;
  for (let round = 0; round < 3; round++) {
    await sleep(1_200);
    const both = (await race([() => a.lanes("heartbeat"), () => a.lanes("heartbeat")])).map((r) => expectOk(r, "heartbeat"));
    for (const hb of both) assert.equal(hb.claim.ticket, T.totals, `round ${round}`);
    const renewed = both.filter((hb) => hb.renewed).length;
    assert.ok(renewed >= 1, `round ${round}: the claim was due, so at least one call renewed it`);
    written += renewed;
  }
  assert.match(claimOf(expectOk(await w.owner.lanes("status"), "status"), T.totals)?.lane ?? "", /\/agent-a$/);
  const events = expectOk(await a.lanes("events"), "events").events.filter((e) => e.ticket === T.totals && e.kind === "renew");
  assert.equal(events.length, written, "the log holds exactly the renewals heartbeat said it wrote");
});

test("claims: calls at once, in one lane and in lanes of one clone, all succeed after origin moves", TIMEOUT, async (t) => {
  // An agent, its session's hook and a person's status read, in two lanes of one clone, each
  // reading origin just after it moved: every read wants the same refs brought up to date.
  // Seen on CI (run 50312880202): one heartbeat of two lost a local ref lock and said origin
  // could not be reached.
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  const b = await w.lane("agent-b");
  const elsewhere = await w.machine("elsewhere");
  expectOk(await a.lanes("claim", T.totals), "claim");
  for (let round = 0; round < 3; round++) {
    await elsewhere.git("-c", "user.name=elsewhere", "-c", "user.email=elsewhere@example.invalid", "commit", "-q", "--allow-empty", "-m", `round ${round}`);
    await elsewhere.git("push", "-q", "--no-verify", "origin", "HEAD:main");
    const calls = [
      ...Array.from({ length: 4 }, () => ["heartbeat", () => a.lanes("heartbeat")] as const),
      ...Array.from({ length: 4 }, () => ["status", () => a.lanes("status")] as const),
      ...Array.from({ length: 4 }, () => ["status", () => b.lanes("status")] as const),
    ];
    const results = await race(calls.map(([, call]) => call));
    results.forEach((r, i) => expectOk(r, calls[i]?.[0] ?? "status"));
  }
});

test("claims: heartbeat renews only once a third of the lease has passed, never shortens a claim, and says whether it renewed", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  const renewals = async () =>
    expectOk(await a.lanes("events"), "events").events.filter((e) => e.ticket === T.totals && e.kind === "renew").length;
  const claimed = expectOk(await a.lanes("claim", T.totals, "--ttl", "6"), "claim");

  // Just claimed: two-thirds of the lease is left, so there is nothing to renew and no push.
  const fresh = expectOk(await a.lanes("heartbeat"), "heartbeat");
  assert.equal(fresh.renewed, false, "a fresh claim is not renewed");
  assert.deepEqual(fresh.lane, claimed.lane, "heartbeat names the lane and its port, as claim does (ADR 0006)");
  assert.equal(fresh.claim.state, "held");
  assert.equal(fresh.claim.expires, claimed.claim.expires, "the claim is left as it was");
  assert.equal(fresh.claim.generation, claimed.claim.generation);
  assert.equal(await renewals(), 0, "nothing was written");

  // Past a third of the 6-second lease: renewed, one generation on.
  await sleep(2_500);
  const due = expectOk(await a.lanes("heartbeat"), "heartbeat");
  assert.equal(due.renewed, true, "a claim a third through its lease is renewed");
  assert.equal(due.claim.generation, claimed.claim.generation + 1);
  assert.ok(Date.parse(due.claim.expires ?? "") > Date.parse(claimed.claim.expires ?? ""), "the renewal moves expiry on");
  assert.equal(await renewals(), 1);

  // A longer lease than what is left renews at once; a shorter one is no reason to write, and
  // never shortens the claim.
  const longer = expectOk(await a.lanes("heartbeat", "--ttl", "600"), "heartbeat");
  assert.equal(longer.renewed, true, "a longer lease renews at once");
  assert.ok(Date.parse(longer.claim.expires ?? "") - Date.now() > 500_000, "the claim now runs about 10 minutes");
  const shorter = expectOk(await a.lanes("heartbeat", "--ttl", "6"), "heartbeat");
  assert.equal(shorter.renewed, false, "a shorter lease than what is left is not renewed");
  assert.equal(shorter.claim.expires, longer.claim.expires, "and the claim is not shortened");
  const own = expectOk(await a.lanes("heartbeat"), "heartbeat");
  assert.equal(own.renewed, false, "its own 10-minute lease is fresh");
  assert.equal(await renewals(), 2);

  // A landing claim does not lapse: there is never anything to renew.
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  expectOk(await a.lanes("land"), "land");
  const landing = expectOk(await a.lanes("heartbeat"), "heartbeat");
  assert.equal(landing.claim.state, "landing");
  assert.equal(landing.renewed, false, "a landing claim is never renewed");
  assert.equal(await renewals(), 2);
});

test("claims: once its ticket has landed, a lane holds nothing: heartbeat, land and release answer no-claim, following main", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.contract), "claim");
  await a.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  expectOk(await a.lanes("land"), "land");
  assert.equal(expectOk(await a.lanes("heartbeat"), "heartbeat").claim.state, "landing", "waiting to land, the lane still holds it");

  // Step 12's F12: after the merge, heartbeat went on answering with the claim as landing.
  const landed = await w.merge(BRANCH[T.contract]);
  expectRefused(await a.lanes("heartbeat"), "heartbeat", "no-claim");
  expectRefused(await a.lanes("land"), "land", "no-claim");
  expectRefused(await a.lanes("release"), "release", "no-claim");

  // The answer follows main: a landing reverted there is the lane's again, until it lands again.
  const reverted = await w.revert(landed);
  assert.equal(expectOk(await a.lanes("heartbeat"), "heartbeat").claim.state, "landing", "reverted on main: still the lane's");
  await w.revert(reverted);
  expectRefused(await a.lanes("heartbeat"), "heartbeat", "no-claim");

  // Holding nothing, the lane claims the ticket the landing made ready.
  expectOk(await a.lanes("claim", T.rules), "claim");
  assert.equal(expectOk(await a.lanes("heartbeat"), "heartbeat").claim.ticket, T.rules);
});

test("claims: a lane that holds nothing has nothing to renew, release or land", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.lane("agent-a");
  expectRefused(await lane.lanes("heartbeat"), "heartbeat", "no-claim");
  expectRefused(await lane.lanes("release"), "release", "no-claim");
  expectRefused(await lane.lanes("land"), "land", "no-claim");
});

test("claims: claiming fails closed when the shared remote cannot be reached", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.machine("offline");
  const branch = await lane.branch();
  await lane.git("remote", "set-url", "origin", `${w.root}/no-such-remote.git`);

  expectFailure(await lane.lanes("claim", T.totals), "unreachable");
  assert.equal(await lane.branch(), branch, "a lane that could not claim does not start");

  await lane.git("remote", "set-url", "origin", w.origin);
  assert.equal(live(expectOk(await lane.lanes("status"), "status")).length, 0, "nothing was claimed");
  assert.equal((await w.remoteClaims()).size, 0);
});

test("claims: an agent killed while holding a claim loses it after its lease, and the next lane takes over", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);

  const agent = await a.startAgent(T.contract, 3, 500);
  t.after(() => agent.kill());
  await sleep(4_500);
  assert.deepEqual(agent.failures, [], "every renewal succeeded");
  assert.ok(agent.renewals.length >= 3, `the agent renewed (${agent.renewals.length} times)`);
  const stillHeld = expectRefused(await b.lanes("claim", T.contract), "claim", "held");
  assert.equal(stillHeld.holder?.lane, agent.claim.lane.id, "renewals kept the claim past its first lease");

  await agent.kill();
  expectRefused(await b.lanes("claim", T.contract), "claim", "held");
  await sleep(4_000);

  const taken = expectOk(await b.lanes("claim", T.contract), "claim");
  assert.equal(taken.takeover?.from, agent.claim.lane.id);
  assert.equal(await b.branch(), BRANCH[T.contract], "the new lane is on the ticket's branch, though the dead lane's worktree still has it");
  expectRefused(await a.lanes("heartbeat"), "heartbeat", "lost");
  expectRefused(await a.lanes("release"), "release", "lost");

  const events = expectOk(await b.lanes("events"), "events").events.filter((e) => e.ticket === T.contract);
  assert.deepEqual(storyOf(events, T.contract), ["claim agent-a", "renew agent-a", "takeover agent-b from agent-a"]);
  events.forEach((e, i) => {
    if (i > 0) assert.equal(e.generation, events[i - 1]!.generation + 1, "each event moves the generation by one");
  });
});

test("claims: a claim killed part way leaves one holder or none, and no lock that needs clearing by hand", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [victim, other] = await Promise.all([w.machine("victim"), w.machine("other")]);

  // Time one whole claim, so the kills land before, during and after its push.
  const started = Date.now();
  expectOk(await victim.lanes("claim", T.badge, "--ttl", "2"), "claim");
  const took = Date.now() - started;
  expectOk(await victim.lanes("release"), "release");

  for (const delay of [0, 0.25, 0.5, 0.75, 0.9].map((f) => Math.round(f * took))) {
    const child = spawnLanes(victim.dir, w.env, ["claim", T.badge, "--ttl", "2"]);
    const closed = new Promise((resolve) => child.once("close", resolve)); // before the kill: it may finish first
    await sleep(delay);
    child.kill("SIGKILL");
    await closed;

    const status = expectOk(await other.lanes("status"), "status");
    const holders = live(status).filter((c) => c.ticket === T.badge);
    assert.ok(holders.length <= 1, `killed after ${delay} ms: at most one holder`);
    if (holders[0]) assert.match(holders[0].lane, /\/victim$/, "if anyone holds it, the killed lane does");
    assert.ok((await w.remoteClaims()).size <= 1, "at most one claim ref");

    await sleep(2_500);
    expectOk(await other.lanes("claim", T.badge), "claim");
    expectOk(await other.lanes("release"), "release");
  }
  // The killed lane itself recovers by claiming again: nothing of its own was left locked.
  expectOk(await victim.lanes("claim", T.badge), "claim");
});
