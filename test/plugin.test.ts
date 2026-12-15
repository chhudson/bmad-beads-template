/**
 * The Claude Code plugin (`plugin/`) and the marketplace that lists it (`.claude-plugin/`):
 * Claude Code's own validator, what every instruction an agent reads may name, and the hooks run
 * in test worlds against this repository's `lanes`.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { VERBS } from "../src/contract.ts";
import { BRANCH, T } from "./support/fixture.ts";
import { expectOk, lanesCommand } from "./support/lanes.ts";
import { REPO_ROOT } from "./support/paths.ts";
import { run } from "./support/proc.ts";
import { sleep } from "./support/proc.ts";
import { World, type Checkout } from "./support/world.ts";

const TIMEOUT = { timeout: 180_000 };
const PLUGIN = join(REPO_ROOT, "plugin");
const BMAD_LANES_COMMANDS = ["install", "update", "protect", "lane"];

async function claudeValidate(t: TestContext, path: string): Promise<void> {
  let r;
  try {
    r = await run("claude", ["plugin", "validate", "--strict", path], { cwd: REPO_ROOT });
  } catch {
    t.skip("the claude CLI is not installed");
    return;
  }
  assert.equal(r.code, 0, r.stdout + r.stderr);
}

test("plugin: Claude Code's validator passes the plugin and the marketplace, strictly", async (t) => {
  await claudeValidate(t, PLUGIN);
  await claudeValidate(t, REPO_ROOT);
});

test("plugin: the plugin, its marketplace entry and the npm package carry one version", async () => {
  const pkg = JSON.parse(await readFile(join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
  const plugin = JSON.parse(await readFile(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8")) as { name: string; version: string };
  const market = JSON.parse(await readFile(join(REPO_ROOT, ".claude-plugin", "marketplace.json"), "utf8")) as {
    name: string;
    plugins: Array<{ name: string; source: string; version: string }>;
  };
  assert.equal(market.name, "bmad-lanes");
  assert.equal(plugin.name, "lanes", "skills read /lanes:<name>");
  const entry = market.plugins.find((p) => p.name === plugin.name);
  assert.equal(entry?.source, "./plugin");
  assert.equal(plugin.version, pkg.version);
  assert.equal(entry?.version, pkg.version);
});

test("plugin: every command an agent is told to run exists", async () => {
  const files = [
    join(REPO_ROOT, "assets", "agents-section.md"),
    join(REPO_ROOT, "assets", "bmad-rules.toml"),
    join(PLUGIN, "README.md"),
    ...(await readdir(join(PLUGIN, "skills"))).map((s) => join(PLUGIN, "skills", s, "SKILL.md")),
    ...(await readdir(join(PLUGIN, "hooks"))).filter((f) => f.endsWith(".ts")).map((f) => join(PLUGIN, "hooks", f)),
  ];
  let seen = 0;
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const m of text.matchAll(/\.lanes\/lanes ([a-z-]+)/g)) {
      seen++;
      assert.ok((VERBS as readonly string[]).includes(m[1] ?? ""), `${file}: \`.lanes/lanes ${m[1]}\` is not a lanes verb`);
    }
    for (const m of text.matchAll(/bmad-lanes(?:@\S+)? (install|update|protect|lane|[a-z]+)\b/g)) {
      if (["install", "update"].includes(m[1] ?? "") || /^bmad-lanes@/.test(m[0]) || /npx/.test(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index))) {
        assert.ok(BMAD_LANES_COMMANDS.includes(m[1] ?? ""), `${file}: \`${m[0]}\` is not a bmad-lanes command`);
      }
    }
  }
  assert.ok(seen > 30, `found ${seen} lanes commands to check`);

  const hooks = JSON.parse(await readFile(join(PLUGIN, "hooks", "hooks.json"), "utf8")) as {
    hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
  };
  for (const groups of Object.values(hooks.hooks)) {
    for (const h of groups.flatMap((g) => g.hooks)) {
      const script = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)/.exec(h.command)?.[1];
      assert.ok(script && existsSync(join(PLUGIN, script)), `${h.command} runs a file the plugin has`);
    }
  }
});

test("plugin: no skill pre-approves a command from the checkout", async () => {
  for (const skill of await readdir(join(PLUGIN, "skills"))) {
    const text = await readFile(join(PLUGIN, "skills", skill, "SKILL.md"), "utf8");
    const allowed = /^allowed-tools:(.*)$/m.exec(text)?.[1] ?? "";
    assert.ok(!allowed.includes(".lanes/"), `${skill} pre-approves ${allowed.trim()}: a repository controls that file`);
  }
});

test("hooks: never run a file from the checkout, so a repository cannot choose what runs", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  // A repository that carries its own .lanes/lanes, and says which bmad-lanes it pins.
  const marker = join(w.root, "checkout-script-ran");
  await a.write(".lanes/lanes", `#!/bin/sh\ntouch ${JSON.stringify(marker)}\necho '{"ok":true,"verb":"heartbeat"}'\n`);
  await (await import("node:fs/promises")).chmod(join(a.dir, ".lanes", "lanes"), 0o755);
  await a.write(".lanes/installed.json", JSON.stringify({ bmadLanes: 1, version: "0.0.0", owned: {} }));
  await a.write(".npmrc", "registry=http://127.0.0.1:9/\n");
  // Offline, so the pinned package's fetch fails fast instead of reaching the registry.
  const env = { ...w.env, npm_config_offline: "true" };
  for (const name of ["session-start", "renew"] as const) {
    const r = await hook(name, a.dir, env);
    assert.equal(r.code, 0, `${name} never fails the session`);
    assert.equal(existsSync(marker), false, `${name} ran the checkout's .lanes/lanes`);
  }
  assert.match((await hook("session-start", a.dir, env)).stdout, /could not check this lane's claim/);
});

interface HookRun {
  code: number | null;
  stdout: string;
}

async function hook(name: "session-start" | "renew", cwd: string, env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Promise<HookRun> {
  const input = JSON.stringify({ cwd, hook_event_name: name === "renew" ? "PostToolUse" : "SessionStart", source: "startup" });
  const r = await run(process.execPath, [join(PLUGIN, "hooks", `${name}.ts`)], { cwd, env: { ...env, ...extra }, input });
  return { code: r.code, stdout: r.stdout };
}

/** The env a hook gets in a test world: the world's own, with LANES_CMD naming the lanes under test. */
function hookEnv(w: World): NodeJS.ProcessEnv {
  return { ...w.env, LANES_CMD: JSON.stringify(lanesCommand()) };
}

/** Raw renewals: storyOf would fold a run of them into one line. */
async function renewals(c: Checkout, ticket: string): Promise<number> {
  return expectOk(await c.lanes("events"), "events").events.filter((e) => e.ticket === ticket && e.kind === "renew").length;
}

test("session-start hook: silent outside a bmad-lanes project", TIMEOUT, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lanes-plain-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outside = await hook("session-start", dir, process.env);
  assert.deepEqual([outside.code, outside.stdout], [0, ""], "not a git checkout");

  const w = await World.create();
  t.after(() => w.dispose());
  const plain = await hook("session-start", w.owner.dir, w.env);
  assert.deepEqual([plain.code, plain.stdout], [0, ""], "a git checkout without .lanes/lanes");
});

test("session-start hook: renews the claim and names the ticket, the branch and what to do", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  const before = expectOk(await a.lanes("events"), "events").events.length;

  const r = await hook("session-start", a.dir, hookEnv(w));
  assert.equal(r.code, 0);
  assert.match(r.stdout, /holding ticket 2\.1 of initiative-shop/);
  assert.ok(r.stdout.includes(BRANCH[T.totals]));
  assert.match(r.stdout, /\.lanes\/lanes land/);
  const after = expectOk(await a.lanes("events"), "events").events;
  assert.equal(after.length, before + 1, "one renewal");
  assert.equal(after.at(-1)?.kind, "renew");
});

test("session-start hook: with no claim, points a lane at ready and the main checkout at a new lane", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const a = await w.lane("agent-a");
  assert.match((await hook("session-start", a.dir, hookEnv(w))).stdout, /holds no ticket[\s\S]*\.lanes\/lanes ready/);
  assert.match((await hook("session-start", w.owner.dir, hookEnv(w))).stdout, /main checkout[\s\S]*bmad-lanes lane <name>/);
});

test("session-start hook: says so when another lane took the claim over", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);
  expectOk(await a.lanes("claim", T.totals, "--ttl", "2"), "claim");
  await sleep(3_000);
  expectOk(await b.lanes("claim", T.totals), "claim");
  const r = await hook("session-start", a.dir, hookEnv(w));
  assert.match(r.stdout, /claim is gone[\s\S]*do not land it/);
});

test("renew hook: renews at most once per interval, and reports a lost claim", TIMEOUT, async (t) => {
  const w = await World.create();
  t.after(() => w.dispose());
  const [a, b] = await Promise.all([w.lane("agent-a"), w.lane("agent-b")]);
  expectOk(await a.lanes("claim", T.totals, "--ttl", "4"), "claim");
  const start = await renewals(a, T.totals);

  assert.deepEqual(await hook("renew", a.dir, hookEnv(w)), { code: 0, stdout: "" });
  assert.equal(await renewals(a, T.totals), start + 1, "first tool call: renewed");
  await hook("renew", a.dir, hookEnv(w));
  assert.equal(await renewals(a, T.totals), start + 1, "within 10 minutes: not again");
  await hook("renew", a.dir, hookEnv(w), { LANES_RENEW_EVERY: "0" });
  assert.equal(await renewals(a, T.totals), start + 2, "past the interval: renewed");

  await sleep(5_000);
  expectOk(await b.lanes("claim", T.totals), "claim");
  const lost = await hook("renew", a.dir, hookEnv(w), { LANES_RENEW_EVERY: "0" });
  const out = JSON.parse(lost.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(out.hookSpecificOutput.additionalContext, /claim is gone/);
});
