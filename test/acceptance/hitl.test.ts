/**
 * Human in the loop: BMAD's `hitl`, `plan_checkpoint` and `done_checkpoint` survive into lanes.
 *
 * BMAD 7.2.1's unattended loop skips a `hitl` ticket because "part of that ticket needs a
 * person", and only the orchestrator honours the checkpoints; the build itself never reads them
 * (`bmad-agent-dev/references/unattended.md`). ADR 0001 lists them as the human gates. Here lanes
 * carries the flags on every ticket, and enforces `hitl` at claim time: an agent's claim on such a
 * ticket is refused, and a person's (`--human`) is not.
 *
 * The flags live on the second initiative's stories, so the other tests' plan is unchanged:
 *   1.1 Nightly backup   hitl
 *   1.2 Restore drill    plan_checkpoint, done_checkpoint
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { INITIATIVE, OTHER_INITIATIVE } from "../support/fixture.ts";
import { expectOk, expectRefused } from "../support/lanes.ts";
import { claimOf } from "../support/views.ts";
import { World } from "../support/world.ts";

const TIMEOUT = { timeout: 120_000 };

test("hitl: every ready ticket carries BMAD's hitl and checkpoint flags", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const lane = await w.lane("agent-a");

  const ops = expectOk(await lane.lanes("ready", "--initiative", OTHER_INITIATIVE), "ready");
  const flags = ops.ready
    .map((x) => [x.ticket, x.hitl, x.plan_checkpoint, x.done_checkpoint])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  assert.deepEqual(flags, [
    ["1.1", true, false, false],
    ["1.2", false, true, true],
  ]);

  const shop = expectOk(await lane.lanes("ready"), "ready");
  assert.equal(shop.initiative, INITIATIVE);
  assert.ok(shop.ready.every((x) => !x.hitl && !x.plan_checkpoint && !x.done_checkpoint), "the shop plan sets no flags");
});

test("hitl: an agent cannot claim a ticket a person must work on; a person can", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const agent = await w.lane("agent-a");
  const human = await w.machine("human");

  const before = await agent.branch();
  expectRefused(await agent.lanes("claim", "1.1", "--initiative", OTHER_INITIATIVE), "claim", "needs-human");
  assert.equal(await agent.branch(), before, "a refused claim leaves the lane as it was");
  assert.equal((await w.remoteClaims()).size, 0, "nothing was claimed");

  const person = expectOk(await human.lanes("claim", "1.1", "--initiative", OTHER_INITIATIVE, "--human"), "claim");
  assert.equal(person.claim.human, true);
  assert.equal(person.claim.initiative, OTHER_INITIATIVE);

  // Checkpoints do not stop a claim: the lane's orchestrator honours them, as in BMAD.
  const drill = expectOk(await agent.lanes("claim", "1.2", "--initiative", OTHER_INITIATIVE), "claim");
  assert.equal(drill.claim.human, false);

  const status = expectOk(await w.owner.lanes("status"), "status");
  assert.equal(claimOf(status, "1.1")?.human, true, "status shows who holds what, person or agent");
});
