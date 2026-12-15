/**
 * #87 objectives 6 and 9: the contract itself, and the view of who holds what.
 *
 * Objective 9 (add-on seam): the contract is one command with JSON output and a fixed table of
 * exit codes, and this suite is its conformance suite. LANES_CMD runs it against another provider.
 *
 * Objective 6 (visibility): `lanes status` is the authoritative view (ADR 0001, "Visibility"),
 * so every observer must see the same claims. The other half, that the pull request list agrees,
 * needs the GitHub adapter and a live repository; it is listed in `objectives.test.ts`.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTRACT_VERSION, VERBS } from "../../src/contract.ts";
import { BRANCH, INITIATIVE, T } from "../support/fixture.ts";
import { expectFailure, expectOk } from "../support/lanes.ts";
import { claimKey, live } from "../support/views.ts";
import { World } from "../support/world.ts";

const TIMEOUT = { timeout: 120_000 };

test("contract: capabilities names contract 1 and every verb", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.lane("agent-a");
  const caps = expectOk(await lane.lanes("capabilities"), "capabilities");
  assert.equal(caps.contract, CONTRACT_VERSION);
  assert.deepEqual([...caps.verbs].sort(), [...VERBS].sort());
});

test("contract: a verb the provider does not know exits 2 with one JSON object", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.lane("agent-a");
  const failure = expectFailure(await lane.lanes("teleport"), "unsupported");
  assert.equal(failure.verb, "teleport");
});

test("visibility: every lane, machine and CI runner sees the same claims", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const agent = await w.lane("agent-a");
  const human = await w.machine("human");

  const totals = expectOk(await agent.lanes("claim", T.totals), "claim");
  assert.equal(totals.claim.state, "held");
  assert.equal(totals.claim.initiative, INITIATIVE);
  await agent.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  const landing = expectOk(await agent.lanes("land"), "land");
  assert.equal(landing.claim.state, "landing");

  expectOk(await human.lanes("claim", T.badge), "claim");

  const observers = [agent, human, w.owner, await w.ci()];
  const views = await Promise.all(observers.map(async (o) => live(expectOk(await o.lanes("status"), "status"))));
  const first = views[0] ?? [];
  assert.deepEqual(
    first.map((c) => [c.ticket, c.state, c.branch]).sort(),
    [
      [T.totals, "landing", BRANCH[T.totals]],
      [T.badge, "held", BRANCH[T.badge]],
    ].sort(),
    "two live claims: 2.1 waiting to land, 2.2 held",
  );
  for (const [i, view] of views.entries()) {
    assert.deepEqual(view.map(claimKey).sort(), first.map(claimKey).sort(), `${observers[i]?.name} sees the same claims`);
  }
  assert.equal((await w.remoteClaims()).size, 2, "one claim ref per claimed ticket on the shared remote");
});
