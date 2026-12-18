/**
 * What `bmad-lanes install` tells BMAD 7, checked with BMAD's own resolver: the rules section of
 * `_bmad/custom/rules.toml`, and the `.gitattributes` line that lets lanes merge BMAD's shared
 * `deferred-work.md` without a conflict.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { REPO_ROOT } from "./support/paths.ts";
import { check, run } from "./support/proc.ts";
import { World, type Checkout } from "./support/world.ts";

const TIMEOUT = { timeout: 180_000 };
const RESOLVE = join("_bmad", "scripts", "resolve_customization.py");

async function installed(t: TestContext): Promise<{ w: World; o: Checkout }> {
  const w = await World.create();
  t.after(() => w.dispose());
  const r = await run(process.execPath, [join(REPO_ROOT, "src", "bmad-lanes.ts"), "install", "--json"], { cwd: w.owner.dir, env: w.env });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return { w, o: w.owner };
}

interface Checked {
  errors: unknown[];
  warnings: Array<{ rule?: string; message?: string }>;
}

async function resolve(o: Checkout, skill: string, ...extra: string[]): Promise<Record<string, unknown>> {
  const out = await check("uv", ["run", "--quiet", RESOLVE, "--skill", join(".claude", "skills", skill), "--project-root", o.dir, ...extra], {
    cwd: o.dir,
    env: o.world.env,
  });
  return JSON.parse(out) as Record<string, unknown>;
}

function surface(resolved: Record<string, unknown>, name: "workflow" | "agent"): Record<string, unknown> {
  return (resolved[name] ?? {}) as Record<string, unknown>;
}

test("rules: BMAD's resolver accepts the section for every installed skill, with no errors or warnings", TIMEOUT, async (t) => {
  const { o } = await installed(t);
  // Every skill BMAD lets a project customise: the ones that ship a customize.toml.
  const skills = (await readdir(join(o.dir, ".claude", "skills"))).filter((s) => existsSync(join(o.dir, ".claude", "skills", s, "customize.toml")));
  assert.ok(skills.length > 15, `found ${skills.length} skills`);
  for (const skill of skills) {
    const c = (await resolve(o, skill, "--check")) as unknown as Checked;
    assert.deepEqual(c.errors, [], `${skill}: errors`);
    assert.deepEqual(c.warnings, [], `${skill}: warnings`);
  }
});

test("rules: the build skills and the dev agent resolve with the lanes instructions", TIMEOUT, async (t) => {
  const { o } = await installed(t);

  const auto = surface(await resolve(o, "bmad-build-auto"), "workflow");
  assert.match(String(auto["on_complete"]), /\.lanes\/lanes land/);
  assert.match(JSON.stringify(auto["activation_steps_append"]), /\.lanes\/lanes claim <ref>/);
  // A heartbeat that fails could not check the lane's claim: since 1.1.0 that includes a tickets.py
  // that cannot run, which 1.0.3 read as "holds a landing claim" (lanes-todo, 2026-12-17).
  assert.match(
    JSON.stringify(auto["activation_steps_append"]),
    /If heartbeat exits with a code other than 0 or 3, lanes could not check this lane's claim: HALT with status `blocked` and blocking condition `lanes: <its message>`/,
    "the activation check says what to do when heartbeat fails",
  );
  const autoFacts = JSON.stringify(auto["persistent_facts"]);
  assert.match(autoFacts, /\.lanes\/lanes ready/, "the shared facts reach it");
  assert.match(autoFacts, /\.lanes\/lanes heartbeat/, "and its own renewal fact, from a second rule");
  // Step 12 (F8): "at the start of each step" was read as "before most commands", 13 renewals in
  // 30 minutes. The fact asks for the budget instead (ADR 0005).
  assert.match(autoFacts, /at least every 10 minutes/, "the renewal fact states the budget");
  assert.doesNotMatch(autoFacts, /at the start of each step, run/, "and no longer asks for a renewal at every step");

  const build = surface(await resolve(o, "bmad-build"), "workflow");
  // ADR 0006: test-first and the lane's port are the project's rules, for every build skill, not
  // habits of one person's own settings.
  for (const [skill, facts] of [["bmad-build-auto", autoFacts], ["bmad-build", JSON.stringify(build["persistent_facts"])]] as const) {
    assert.match(facts, /test first/i, `${skill}: the test-first rule`);
    assert.match(facts, /watch it fail/, `${skill}: a test is seen failing before the code`);
    assert.match(facts, /lane\.port/, `${skill}: servers listen on the lane's port`);
    // ADR 0007: a lane bmad-lanes start opens has its port in LANES_PORT, which comes first.
    assert.match(facts, /`LANES_PORT` when it is set, else `lane\.port`/, `${skill}: LANES_PORT first`);
    assert.match(facts, /check, don't assume/, `${skill}: facts about others' code are checked, not remembered`);
    assert.match(facts, /Record each such fact in the plan with where you checked it/, `${skill}: the evidence is recorded`);
  }
  assert.match(JSON.stringify(build["activation_steps_append"]), /--human/, "an interactive build is a person's claim");
  // #111: the person's build had no word for a heartbeat that fails, which since 1.1.0 includes
  // exit 1 when lanes cannot check the claim. It stops for the user, where the agent's build halts.
  assert.match(
    JSON.stringify(build["activation_steps_append"]),
    /If heartbeat exits with a code other than 0 or 3, lanes could not check this lane's claim: tell the user what lanes said and stop until they decide/,
    "the person's activation check says what to do when heartbeat fails",
  );
  assert.match(String(build["on_complete"]), /offer `\.lanes\/lanes land`/);

  const review = surface(await resolve(o, "bmad-code-review"), "workflow");
  assert.match(String(review["on_complete"]), /landing/);

  const dev = await resolve(o, "bmad-agent-dev");
  assert.match(String(surface(dev, "workflow")["unattended_before"]), /\.lanes\/lanes ready` instead of `tickets\.py next`/);
  // ADR 0007, "--loop": under the lane policy a new claude process can neither write its folder nor
  // reach the API, so each worker is a subagent, never BMAD's default headless or background session.
  const worker = String(surface(dev, "workflow")["unattended_worker"]);
  assert.match(worker, /subagent/);
  assert.doesNotMatch(worker, /headless or background session/, "BMAD's own default is replaced");
  assert.match(JSON.stringify(surface(dev, "agent")["persistent_facts"]), /never approve, merge or arm auto-merge/);
});

test("rules: a team's own rules in rules.toml are kept and still apply", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const o = w.owner;
  await o.write("_bmad/custom/rules.toml", '[[rules]]\nid = "team-tone"\nmatch = "bmad-build"\n\n[rules.workflow]\npersistent_facts = ["Team: write British English."]\n');
  const r = await run(process.execPath, [join(REPO_ROOT, "src", "bmad-lanes.ts"), "install", "--json"], { cwd: o.dir, env: w.env });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok((await o.read("_bmad/custom/rules.toml")).startsWith('[[rules]]\nid = "team-tone"'));
  const facts = JSON.stringify(surface(await resolve(o, "bmad-build"), "workflow")["persistent_facts"]);
  assert.match(facts, /British English/);
  assert.match(facts, /\.lanes\/lanes ready/);
});

test("gitattributes: two lanes' deferred-work.md entries merge without a conflict", TIMEOUT, async (t) => {
  const { w, o } = await installed(t);
  await o.commitAll("Install bmad-lanes");
  await o.git("push", "-q", "--no-verify", "origin", "main"); // the owner lands the install once, before main is protected
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);
  const deferred = "_bmad-output/initiative-shop/deferred-work.md";
  // The control: a file the line does not cover, written the same way, must conflict.
  const control = "_bmad-output/initiative-shop/other-notes.md";
  for (const [lane, who] of [[a, "a"], [b, "b"]] as const) {
    await lane.git("switch", "-q", "-c", `epic-cart/${who}`);
    await lane.write(deferred, `- deferred by ${who}\n`);
    await lane.write(control, `- note by ${who}\n`);
    await lane.commitAll(`Lane ${who} defers something`);
  }
  await a.push();
  await w.squash("epic-cart/a");

  await b.git("fetch", "-q", "origin");
  const merged = await b.gitRun("-c", "user.name=b", "-c", "user.email=b@example.invalid", "merge", "--no-edit", "origin/main");
  const conflicted = (await b.git("diff", "--name-only", "--diff-filter=U")).split("\n").filter(Boolean);
  assert.notEqual(merged.code, 0, "the control file conflicts, so the merge stops");
  assert.deepEqual(conflicted, [control], "only the control conflicts; deferred-work.md merged");
  const both = await b.read(deferred);
  assert.match(both, /deferred by a/);
  assert.match(both, /deferred by b/);
});
