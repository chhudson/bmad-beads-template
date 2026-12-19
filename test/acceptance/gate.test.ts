/**
 * #87 objective 5, ordered landing: work lands through pull requests, and a dependent's pull
 * request fails the ticket gate until its prerequisite has landed; a stale base must be updated
 * before merging.
 *
 * ADR 0001: the ticket gate is a plain script any CI can run. It fails a pull request whose
 * story's prerequisites have not landed on the base, whose own status is not `built` or later, or
 * whose lane no longer holds the claim. "Up to date with main" is required as well. `World.gate`
 * runs it the way CI does: in a fresh clone with no personal config.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BRANCH, INITIATIVE, T } from "../support/fixture.ts";
import { expectOk, expectRefused, explain } from "../support/lanes.ts";
import { sleep } from "../support/proc.ts";
import { claimOf, failing } from "../support/views.ts";
import { World } from "../support/world.ts";

const TIMEOUT = { timeout: 180_000 };
const ALL_CHECKS = ["claim-held", "prerequisites-landed", "status-built", "up-to-date"];

test("gate: a pull request that carries no ticket passes", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const docs = await w.machine("docs");
  await docs.git("switch", "-q", "-c", "docs/readme");
  await docs.write("README.md", "# Shop\n");
  await docs.commitAll("Add a README");
  await docs.push();

  const gate = expectOk(await w.gate("docs/readme"), "gate");
  assert.equal(gate.ticket, null);
  assert.deepEqual(failing(gate.checks), []);
});

test("gate: a folder of the plan that holds its own file but is no ticket container, such as BMAD's migration record, is not read as one", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  // BMAD 7's `bmad migrate method` leaves its plan in the output folder, named after its folder:
  // slide3-os's upgrade rehearsal, 2026-12-17, where every pull request's gate then failed.
  const o = w.owner;
  await o.git("fetch", "-q", "origin");
  await o.git("checkout", "-q", "main");
  await o.git("reset", "-q", "--hard", "origin/main");
  await o.write("_bmad-output/migration-v6-v7/migration-v6-v7.md", "---\ntitle: Migration v6 to v7\ntype: migration\nstatus: done\n---\n# Migration v6 to v7\n");
  await o.commitAll("Migrate the plan from BMAD 6");
  await o.git("push", "-q", "--no-verify", "origin", "main");

  const docs = await w.machine("docs");
  await docs.git("switch", "-q", "-c", "docs/readme");
  await docs.write("README.md", "# Shop\n");
  await docs.commitAll("Add a README");
  await docs.push();
  const plain = expectOk(await w.gate("docs/readme"), "gate");
  assert.equal(plain.ticket, null);
  assert.deepEqual(failing(plain.checks), []);

  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  await a.mark(T.totals, "built");
  await a.commitAll("2.1: built");
  await a.push();
  const built = expectOk(await w.gate(BRANCH[T.totals]), "gate");
  assert.equal(built.ticket?.ticket, T.totals, "the initiative's tickets are still found");
  assert.deepEqual(failing(built.checks), []);
});

test("ids with a letter: a plan BMAD migrated from v6, with a story 2.2a, is read, claimed, waited on and landed like any other", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  // BMAD 7's `bmad migrate method` keeps a v6 story's letter: Story 2.6a becomes `id = "6a"`
  // (migration-1.toml, "The ticket tree"). On the first project with such ids every pull request's
  // gate failed, also on one that carried no ticket (2026-12-19).
  const toml = `_bmad-output/${INITIATIVE}/tickets/epic-cart/tickets/tickets.toml`;
  const o = w.owner;
  await o.write(toml, `${await o.read(toml)}
[[entry]]
id = "2a"
type = "story"
title = "Cart badge colours"

[[entry]]
id = 3
type = "story"
title = "Cart summary"
after = ["2a"]
`);
  await o.commitAll("Plan 2.2a, and 2.3 after it");
  await o.git("push", "-q", "--no-verify", "origin", "main");

  const docs = await w.machine("docs");
  await docs.git("switch", "-q", "-c", "docs/readme");
  await docs.write("README.md", "# Shop\n");
  await docs.commitAll("Add a README");
  await docs.push();
  const plain = expectOk(await w.gate("docs/readme"), "gate");
  assert.equal(plain.ticket, null);
  assert.deepEqual(failing(plain.checks), []);

  const a = await w.lane("agent-a");
  const before = expectOk(await a.lanes("ready"), "ready");
  assert.ok(before.ready.some((r) => r.ticket === "2.2a"), "2.2a is ready");
  assert.deepEqual(before.blocked.find((b) => b.ticket === "2.3")?.waiting_on, ["2.2a"], "a prerequisite in the same epic is named by its ref");

  const claim = expectOk(await a.lanes("claim", "2.2a"), "claim");
  assert.equal(claim.claim.branch, "epic-cart/2a-cart-badge-colours");
  await a.build("2.2a", { "app/badge.ts": 'export const badge = "red";\n' });
  await a.push();
  const gate = expectOk(await w.gate("epic-cart/2a-cart-badge-colours"), "gate");
  assert.equal(gate.ticket?.ticket, "2.2a");
  assert.deepEqual(failing(gate.checks), []);

  await w.merge("epic-cart/2a-cart-badge-colours");
  const after = expectOk(await a.lanes("ready"), "ready");
  assert.ok(after.ready.some((r) => r.ticket === "2.3"), "2.3 is ready once 2.2a has landed");
});

test("gate: a story that is not built yet fails, and passes once it is", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  await a.mark(T.totals, "in-progress");
  await a.commitAll("2.1: in-progress");
  await a.push();

  const early = expectRefused(await w.gate(BRANCH[T.totals]), "gate", "gate");
  assert.deepEqual(failing(early.checks), ["status-built"]);

  await a.mark(T.totals, "built");
  await a.commitAll("2.1: built");
  await a.push();
  const gate = expectOk(await w.gate(BRANCH[T.totals]), "gate");
  assert.equal(gate.ticket?.ticket, T.totals);
  assert.deepEqual(gate.checks.map((c) => c.name).sort(), ALL_CHECKS, "a ticket's gate runs every check");
  assert.deepEqual(failing(gate.checks), []);
});

test("gate: a story built without holding its claim fails", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const rogue = await w.machine("rogue");
  await rogue.git("switch", "-q", "-c", BRANCH[T.badge]);
  await rogue.build(T.badge, { "app/cart.ts": 'export const cartLabel = "Cart (badge)";\n' });
  await rogue.push();

  const gate = expectRefused(await w.gate(BRANCH[T.badge]), "gate", "gate");
  assert.deepEqual(failing(gate.checks), ["claim-held"]);
});

test("gate: a story whose claim ran out fails", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals, "--ttl", "2"), "claim");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  await a.push();
  await sleep(3_000);

  const gate = expectRefused(await w.gate(BRANCH[T.totals]), "gate", "gate");
  assert.deepEqual(failing(gate.checks), ["claim-held"]);
});

test("gate: a branch's own copy of BMAD is never run; the rule comes from the base", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  await a.mark(T.totals, "in-progress");
  // The branch swaps in a tickets.py that leaves a mark and says every ticket is built.
  const marker = join(w.root, "branch-code-ran");
  const fake = [
    "import json, pathlib",
    `pathlib.Path(${JSON.stringify(marker)}).write_text("ran")`,
    'row = {"ref": "2.1", "epic": "epic-cart", "title": "Cart totals", "status": "built", "hitl": False}',
    'print(json.dumps({"folder": "initiative-shop", "tickets": [row], "ready_to_start": [], "in_progress": [row], "blocked": []}))',
    "",
  ].join("\n");
  await a.write("_bmad/method/scripts/tickets.py", fake);
  await a.commitAll("2.1: in-progress, and a tickets.py of its own");
  await a.push();

  const gate = expectRefused(await w.gate(BRANCH[T.totals]), "gate", "gate");
  assert.deepEqual(failing(gate.checks), ["status-built"], "the base's tickets.py reads the branch's plan: in-progress");
  assert.equal(existsSync(marker), false, "the branch's tickets.py never ran");
});

test("gate: config the branch plants for uv is never read", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  // uv reads uv.toml from the folders around the script it runs, and in CI those folders are
  // the pull request's checkout. This one would move uv's cache, which leaves a folder behind.
  const marker = join(w.root, "planted-uv-cache");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  await a.write("uv.toml", `cache-dir = ${JSON.stringify(marker)}\n`);
  await a.commitAll("A uv.toml of the branch's own");
  await a.push();

  // As actions/checkout does: the runner's working tree is the pull request's.
  const ci = await w.ci();
  await ci.git("checkout", "-q", BRANCH[T.totals]);
  assert.equal(existsSync(marker), false, "nothing has read the planted uv.toml yet");
  expectOk(await ci.lanes("gate", "--branch", BRANCH[T.totals]), "gate");
  assert.equal(existsSync(marker), false, "the gate's uv read the branch's uv.toml");
});

test("gate: a branch whose plan the base's BMAD cannot read fails closed", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const rogue = await w.machine("rogue");
  await rogue.git("switch", "-q", "-c", BRANCH[T.badge]);
  await rogue.build(T.badge, { "app/cart.ts": 'export const cartLabel = "Cart (badge)";\n' });
  await rogue.write("_bmad-output/initiative-shop/tickets/tickets.toml", "[[epic]\nthis is not toml\n");
  await rogue.commitAll("2.2: built, and a plan nobody can read");
  await rogue.push();

  const r = await w.gate(BRANCH[T.badge]);
  assert.notEqual(r.code, 0, `the gate must not pass a plan it cannot read\n  ${explain(r)}`);
  assert.equal(r.json?.ok, false);
});

test("gate: a dependent fails while its prerequisite is off main, and a stale base must be updated", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);

  expectOk(await a.lanes("claim", T.contract), "claim");
  await a.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  expectOk(await a.lanes("land"), "land");
  const landed = await w.merge(BRANCH[T.contract]);

  expectOk(await b.lanes("claim", T.rules), "claim");
  await b.build(T.rules, { "app/rules.ts": "export const rules = [];\n" });
  expectOk(await b.lanes("land"), "land");

  const reverted = await w.revert(landed);
  const offMain = expectRefused(await w.gate(BRANCH[T.rules]), "gate", "gate");
  assert.deepEqual(failing(offMain.checks), ["prerequisites-landed", "up-to-date"]);

  await w.revert(reverted);
  const stale = expectRefused(await w.gate(BRANCH[T.rules]), "gate", "gate");
  assert.deepEqual(failing(stale.checks), ["up-to-date"], "1.1 is back on main, but 1.2's base is old");

  await b.git("fetch", "-q", "origin");
  await b.git("-c", "user.name=agent-b", "-c", "user.email=agent-b@example.invalid", "merge", "-q", "--no-edit", "origin/main");
  await b.push();
  expectOk(await w.gate(BRANCH[T.rules]), "gate");
  await w.merge(BRANCH[T.rules]);
});

test("land: a branch behind main is refused before anything is pushed, and lands once main is merged in", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);

  // Two lanes start from the same main. b lands first, so a's branch is cut from the old main
  // (step 12, F9: the gate then failed on up-to-date, and nothing told the lane).
  const held = expectOk(await a.lanes("claim", T.totals), "claim");
  expectOk(await b.lanes("claim", T.contract), "claim");
  await b.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  expectOk(await b.lanes("land"), "land");
  await w.merge(BRANCH[T.contract]);

  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  const refused = expectRefused(await a.lanes("land"), "land", "behind");
  assert.ok(refused.message.length > 0, "the refusal says what to do");
  assert.equal((await w.owner.git("ls-remote", "origin", `refs/heads/${BRANCH[T.totals]}`)).trim(), "", "nothing was pushed");
  const after = claimOf(expectOk(await w.owner.lanes("status"), "status"), T.totals);
  assert.equal(after?.state, "held", "the claim stays as it was");
  assert.equal(after?.generation, held.claim.generation);

  // The lane's own fix, as AGENTS.md gives it: merge main in, and land again.
  await a.git("fetch", "-q", "origin", "main");
  await a.git("-c", "user.name=agent-a", "-c", "user.email=agent-a@example.invalid", "merge", "-q", "--no-edit", "origin/main");
  const landed = expectOk(await a.lanes("land"), "land");
  assert.equal(landed.claim.state, "landing");
  expectOk(await w.gate(BRANCH[T.totals]), "gate");
});
