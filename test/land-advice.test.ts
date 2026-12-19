/**
 * Not in the conformance suite: what this provider's `land`, and its gate, tell a lane whose branch
 * is behind main (ADR 0005). The contract fixes only the refusal, `behind`, and the gate's check
 * names; these messages are this provider's advice, so another provider may word its own.
 *
 * Two ways a branch falls behind. Usually main moved on and the lane merges it in. Or the owner
 * pressed the host's "Update branch", so origin's copy of the branch has a merge of main that the
 * lane lacks: merging main locally as well would make `land`'s push a non-fast-forward, so the
 * lane takes origin's copy first.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, T } from "./support/fixture.ts";
import { expectFailure, expectOk, expectRefused } from "./support/lanes.ts";
import { World, type Checkout } from "./support/world.ts";

const TIMEOUT = { timeout: 180_000 };

/** Two lanes from the same main; b's ticket lands, so a's branch falls behind. */
async function behindMain(w: World, landFirst: boolean): Promise<Checkout> {
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);
  expectOk(await a.lanes("claim", T.totals), "claim");
  expectOk(await b.lanes("claim", T.contract), "claim");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  if (landFirst) expectOk(await a.lanes("land"), "land");
  await b.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  expectOk(await b.lanes("land"), "land");
  await w.merge(BRANCH[T.contract]);
  return a;
}

test("land advice: a branch behind main is told to merge main in, rerun the tests and land again", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await behindMain(w, false);
  const { message } = expectRefused(await a.lanes("land"), "land", "behind");
  assert.match(message, /git fetch origin main/);
  assert.match(message, /git merge origin\/main/);
  assert.match(message, /tests/);
  assert.doesNotMatch(message, /git pull/, "origin has no commits of this branch that the lane lacks");
});

test("land advice: after the owner updated the branch on the host, the lane is told to take that update first", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await behindMain(w, true);
  const branch = BRANCH[T.totals];

  // The owner presses "Update branch": the host merges main into the branch on origin.
  const o = w.owner;
  await o.git("fetch", "-q", "origin");
  await o.git("checkout", "-q", "-B", "update-branch", `origin/${branch}`);
  await o.git("-c", "user.name=host", "-c", "user.email=host@example.invalid", "merge", "-q", "--no-edit", "origin/main");
  await o.git("push", "-q", "--no-verify", "origin", `update-branch:${branch}`);
  await o.git("checkout", "-q", "main");

  // Review asked for a change, which the lane commits on its own copy of the branch.
  await a.write("app/cart.ts", 'export const cartLabel = "Cart (totals, reviewed)";\n');
  await a.commitAll("Review: label");
  const { message } = expectRefused(await a.lanes("land"), "land", "behind");
  assert.match(message, new RegExp(`git pull --no-rebase origin ${branch.replace("/", "\\/")}`));

  // Following the advice lands it.
  await a.git("-c", "user.name=agent-a", "-c", "user.email=agent-a@example.invalid", "pull", "-q", "--no-rebase", "origin", branch);
  expectOk(await a.lanes("land"), "land");
  expectOk(await w.gate(branch), "gate");
});

test("gate advice: a branch behind main is told to merge main in, as land says, never to rebase (#109)", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  // a landed before main moved on, so its branch is on origin: a rebase would make its next push a
  // non-fast-forward, which land does not force.
  const a = await behindMain(w, true);
  const branch = BRANCH[T.totals];
  const { checks } = expectRefused(await w.gate(branch), "gate", "gate");
  const detail = checks?.find((c) => c.name === "up-to-date")?.detail ?? "";
  assert.match(detail, /git fetch origin main/, detail);
  assert.match(detail, /git merge origin\/main/, detail);
  assert.doesNotMatch(detail, /rebase/, detail);

  // Following the advice lands it.
  await a.git("fetch", "-q", "origin");
  await a.git("-c", "user.name=agent-a", "-c", "user.email=agent-a@example.invalid", "merge", "-q", "--no-edit", "origin/main");
  expectOk(await a.lanes("land"), "land");
  expectOk(await w.gate(branch), "gate");
});

/** Where the clone's own remote-tracking ref for `branch` points, which every lane of it shares. */
async function tracking(w: World, branch: string): Promise<string> {
  return (await w.owner.git("rev-parse", `refs/remotes/origin/${branch}`)).trim();
}

test("land advice: behind main, origin's copy of the branch is read into the lane's own refs; the clone's origin/<branch> stays put (#108)", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await behindMain(w, true);
  const branch = BRANCH[T.totals];
  const landed = await tracking(w, branch);

  // "Update branch", pressed from another machine, so that only lanes could move this clone's ref.
  const host = await w.machine("host");
  await host.git("checkout", "-q", branch);
  await host.git("-c", "user.name=host", "-c", "user.email=host@example.invalid", "merge", "-q", "--no-edit", "origin/main");
  await host.git("push", "-q", "--no-verify", "origin", `HEAD:${branch}`);

  const { message } = expectRefused(await a.lanes("land"), "land", "behind");
  assert.match(message, /git pull --no-rebase/);
  assert.equal(await tracking(w, branch), landed, "the clone's origin/<branch> did not move");
});

test("land advice: when origin's copy of the branch has commits the lane lacks, the rejected push says to take them first (#108)", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  expectOk(await a.lanes("land"), "land");
  const branch = BRANCH[T.totals];
  const landed = await tracking(w, branch);

  // A reviewer commits a suggestion from the pull request's page: origin's copy moves on, and
  // main does not, so the lane is not behind.
  const reviewer = await w.machine("reviewer");
  await reviewer.git("checkout", "-q", branch);
  await reviewer.write("app/cart.ts", 'export const cartLabel = "Cart (totals, suggested)";\n');
  await reviewer.commitAll("Apply suggestion from review");
  await reviewer.git("push", "-q", "--no-verify", "origin", `HEAD:${branch}`);

  // The lane commits a review fix of its own and lands again: git rejects the push.
  await a.write("app/cart-notes.md", "Totals reviewed.\n");
  await a.commitAll("Review: notes");
  const failure = expectFailure(await a.lanes("land"), "error");
  assert.match(failure.message, new RegExp(`git pull --no-rebase origin ${branch.replace("/", "\\/")}`), failure.message);
  assert.match(failure.message, /Nothing was pushed/, failure.message);
  assert.equal(await tracking(w, branch), landed, "the clone's origin/<branch> did not move");

  // Following the advice lands it.
  await a.git("-c", "user.name=agent-a", "-c", "user.email=agent-a@example.invalid", "pull", "-q", "--no-rebase", "origin", branch);
  expectOk(await a.lanes("land"), "land");
  expectOk(await w.gate(branch), "gate");
});
