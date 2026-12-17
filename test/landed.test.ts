/**
 * Whether a lane's `landing` claim has landed on main (ADR 0006) is BMAD's answer, read with
 * `tickets.py status` on main. When this provider cannot run `tickets.py`, it cannot tell, and says
 * so: it never answers as if nothing had landed.
 *
 * Not in the conformance suite: it puts a `uv` that always fails first on PATH, and uv is this
 * provider's way of running BMAD.
 */

import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BRANCH, INITIATIVE, T } from "./support/fixture.ts";
import { expectFailure, expectOk, expectRefused, lanes } from "./support/lanes.ts";
import { World, type Checkout } from "./support/world.ts";

const TIMEOUT = { timeout: 120_000 };

/** The world's environment with a `uv` first on PATH that prints an error and exits 2, running nothing. */
async function brokenUv(w: World): Promise<NodeJS.ProcessEnv> {
  const bin = join(w.root, "broken-uv");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "uv"), "#!/bin/sh\necho 'error: this uv cannot run anything' >&2\nexit 2\n");
  await chmod(join(bin, "uv"), 0o755);
  return { ...w.env, PATH: `${bin}:${w.env["PATH"] ?? ""}` };
}

/** A world in which lane a's claim on the contract ticket has landed: merged on main. */
async function landed(t: TestContext): Promise<{ w: World; a: Checkout }> {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.contract), "claim");
  await a.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  expectOk(await a.lanes("land"), "land");
  await w.merge(BRANCH[T.contract]);
  return { w, a };
}

test("landed: when tickets.py cannot run, heartbeat, land, release and status fail, and never read a landed claim as landing", TIMEOUT, async (t) => {
  const { w, a } = await landed(t);
  const env = await brokenUv(w);

  // lanes-todo's lane a, 2026-12-17, with 1.0.3: heartbeat answered `landing` with exit 0, so
  // `bmad-lanes start` refused the lane as busy and bmad-build-auto halted on "holds another ticket".
  const hb = expectFailure(await lanes(a.dir, env, ["heartbeat"]), "error");
  assert.match(hb.message, new RegExp(`cannot tell which tickets of ${INITIATIVE} have landed on origin/main`), hb.message);
  assert.match(hb.message, /tickets\.py status .* exited 2: error: this uv cannot run anything/, "BMAD's failure is passed on as it was");
  expectFailure(await lanes(a.dir, env, ["land"]), "error");
  expectFailure(await lanes(a.dir, env, ["release"]), "error");
  expectFailure(await lanes(a.dir, env, ["status"]), "error");

  // With uv working, the claim has ended: the lane holds nothing.
  expectRefused(await a.lanes("heartbeat"), "heartbeat", "no-claim");
});

test("landed: an output folder written with a trailing slash still finds the initiative on main", TIMEOUT, async (t) => {
  const { w, a } = await landed(t);
  const o = w.owner;
  await o.git("fetch", "-q", "origin");
  await o.git("checkout", "-q", "main");
  await o.git("reset", "-q", "--hard", "origin/main");
  await o.write("_bmad/custom/config.toml", '[core]\noutput_folder = "{project-root}/_bmad-output/"\n');
  await o.git("add", "_bmad/custom/config.toml");
  await o.git("-c", "user.name=owner", "-c", "user.email=owner@example.invalid", "commit", "-q", "-m", "Name the output folder");
  await o.git("push", "-q", "--no-verify", "origin", "main");

  // BMAD reads the folder as before: the claim has ended.
  expectRefused(await a.lanes("heartbeat"), "heartbeat", "no-claim");
  // So a tickets.py that cannot run is a failure here too, not "nothing landed".
  expectFailure(await lanes(a.dir, await brokenUv(w), ["heartbeat"]), "error");
});

test("landed: an initiative named by its path from the project root is found on main too", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  const initiative = `_bmad-output/${INITIATIVE}`;
  expectOk(await a.lanes("claim", T.contract, "--initiative", initiative), "claim");
  await a.build(T.contract, { "app/pricing.ts": 'export const currency = "USD";\n' });
  expectOk(await a.lanes("land"), "land");
  await w.squash(BRANCH[T.contract]);

  expectRefused(await a.lanes("heartbeat"), "heartbeat", "no-claim");
  expectFailure(await lanes(a.dir, await brokenUv(w), ["heartbeat"]), "error");
});

test("landed: a claim naming a folder of main outside the plan has nothing landed, and does not fail status", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  // Anyone who can push can write a claim. This one names `app`, a folder main has at its root but
  // outside the plan: the snapshot BMAD reads holds only `_bmad/` and the output folder.
  const ref = "refs/claims/app/9.9";
  const tree = (await a.git("mktree")).trim();
  const record = { lanes: 1, kind: "land", state: "landing", initiative: "app", ticket: "9.9", lane: "someone@host/x", generation: 2, at: new Date().toISOString(), expires: null, ttl: null, branch: "app/9-9", port: 20001, human: false };
  const stray = (await a.git("commit-tree", tree, "-m", `land app/9.9\n\n${JSON.stringify(record)}`)).trim();
  await a.git("push", "-q", "--no-verify", "origin", `${stray}:${ref}`);

  const st = expectOk(await a.lanes("status"), "status");
  assert.equal(st.claims.find((c) => c.initiative === "app")?.state, "landing", "nothing of a folder outside the plan has landed");
});

test("landed: an initiative whose folder is not on main has nothing landed there, and BMAD is not run for it", TIMEOUT, async (t) => {
  const { w, a } = await landed(t);
  // The owner moves the initiative's folder out of the plan on main.
  const o = w.owner;
  await o.git("fetch", "-q", "origin");
  await o.git("checkout", "-q", "main");
  await o.git("reset", "-q", "--hard", "origin/main");
  await o.git("rm", "-r", "-q", `_bmad-output/${INITIATIVE}`);
  await o.git("-c", "user.name=owner", "-c", "user.email=owner@example.invalid", "commit", "-q", "-m", "Archive the initiative");
  await o.git("push", "-q", "--no-verify", "origin", "main");

  const env = await brokenUv(w);
  const hb = expectOk(await lanes(a.dir, env, ["heartbeat"]), "heartbeat");
  assert.equal(hb.claim.state, "landing", "main no longer has the plan, so nothing of it has landed there");
  const st = expectOk(await lanes(a.dir, env, ["status"]), "status");
  assert.equal(st.claims.find((c) => c.ticket === T.contract)?.state, "landing");
});
