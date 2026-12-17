/**
 * `bmad-lanes start` (ADR 0007): a lane started with one command, which claims in the shell before
 * any session opens. Stubs of claude, gh, npx, herdr-app, tmux and osascript stand first on PATH
 * (`support/stubs.ts`), so no test opens a real session or terminal; the npx stub runs the lanes
 * under test. Every test asks npm and uv for caches it moved, so a fixed path would show.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { chmod, cp, mkdir, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { deflateSync } from "node:zlib";
import { laneIdFor, portFor } from "../src/lane.ts";
import { VERSION } from "../src/package-info.ts";
import { BRANCH, T } from "./support/fixture.ts";
import { expectOk, explain } from "./support/lanes.ts";
import { REPO_ROOT } from "./support/paths.ts";
import { check, run, type RunResult } from "./support/proc.ts";
import { lanesFolder, lanesVerb, Stubs, type StubCall } from "./support/stubs.ts";
import { Checkout, World } from "./support/world.ts";

const TIMEOUT = { timeout: 240_000 };
const START = join(REPO_ROOT, "src", "bmad-lanes.ts");

/** The variables a Claude session sets in its environment, which must not reach a lane by inheritance. */
const SESSION_VARS = { CLAUDECODE: "1", CLAUDE_CODE_MESSAGING_TOKEN: "leaked-token", CLAUDE_CODE_SESSION_ID: "caller", CLAUDE_PID: "4242", CLAUDE_EFFORT: "max" };

interface Env {
  [k: string]: string | undefined;
}

interface Setup {
  w: World;
  s: Stubs;
  npmCache: string;
  uvCache: string;
  gitDir: string;
}

type Started = RunResult & { json: Record<string, unknown> | undefined };

/** A world whose main has bmad-lanes installed, as the owner would land it, with the stubs ready. */
async function setup(t: TestContext): Promise<Setup> {
  const w = await World.create();
  t.after(() => w.dispose());
  const installed = await run(process.execPath, [START, "install", "--json"], { cwd: w.owner.dir, env: w.env });
  assert.equal(installed.code, 0, installed.stdout + installed.stderr);
  await w.owner.commitAll("Install bmad-lanes");
  await w.owner.git("push", "-q", "--no-verify", "origin", "main");
  const s = await Stubs.create(join(w.root, "stubs"));
  // uv reports UV_CACHE_DIR as given; a link to the real cache keeps tickets.py's dependency offline.
  const uvCache = join(w.root, "uv-cache");
  await symlink((await check("uv", ["cache", "dir"], { cwd: w.root, env: w.env })).trim(), uvCache);
  const gitDir = (await w.owner.git("rev-parse", "--path-format=absolute", "--git-common-dir")).trim();
  return { w, s, npmCache: join(w.root, "npm-cache"), uvCache, gitDir };
}

function startEnv(x: Setup, extra: Env = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // Nothing of the session these tests may run in: each test sets what it means to.
  for (const [k, v] of Object.entries(x.w.env)) if (!/^CLAUDE/.test(k)) env[k] = v;
  env["npm_config_cache"] = x.npmCache;
  env["XDG_CACHE_HOME"] = join(x.w.root, "xdg-cache");
  env["UV_CACHE_DIR"] = x.uvCache;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return x.s.env(env);
}

async function start(x: Setup, args: string[], extra: Env = {}): Promise<Started> {
  const r = await run(process.execPath, [START, "start", ...args], { cwd: x.w.owner.dir, env: startEnv(x, extra) });
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    json = undefined;
  }
  return { ...r, json };
}

function said(r: Started): string {
  return `exit ${r.code}\n${r.stdout}${r.stderr}`;
}

function expectedPolicy(x: Setup, lane: string, laneCache: string): unknown {
  // Every worktree's git folder the main checkout records, the lane's own included, by exact path
  // (Linux reads no wildcard in denyWrite), and by wildcard for lanes made later (macOS).
  const records = join(x.gitDir, "worktrees");
  const lanes = new Set([...(existsSync(records) ? readdirSync(records) : []), basename(lane)]);
  const files = [
    ...["config", "config.worktree", "HEAD", "index", "commondir", "gitdir", "objects/info/alternates"].map((p) => join(x.gitDir, p)),
    ...[...lanes].flatMap((l) => ["commondir", "gitdir", "config.worktree"].map((p) => join(records, l, p))),
    ...["commondir", "gitdir", "config.worktree"].map((p) => join(records, "*", p)),
    join(lane, ".git"),
    join(lane, ".mcp.json"),
    // Claude Code runs it before each Bash command, and Claude's file tools work outside the sandbox
    // (security review of a84a525).
    join(laneCache, "env.sh"),
  ];
  const folders = [
    ...["hooks", "info", "modules", "lanes", "remotes", "branches", "rebase-merge", "rebase-apply", "sequencer"].map((p) => join(x.gitDir, p)),
    join(lane, ".claude"),
  ];
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      network: {
        allowedDomains: ["github.com", "api.github.com", "raw.githubusercontent.com", "registry.npmjs.org", "pypi.org", "files.pythonhosted.org"],
        allowLocalBinding: true,
      },
      filesystem: {
        allowWrite: [join(laneCache, "npm"), join(laneCache, "uv")],
        denyWrite: [...files, ...folders].sort(),
      },
    },
    permissions: {
      disableBypassPermissionsMode: "disable",
      // The same paths for Claude's file tools, which run outside the sandbox. Claude Code applies
      // Edit rules to sandboxed commands as well, so they name no more than denyWrite: the rest of
      // the git folder is what git writes from the lane (measured: Edit on all of it stops commits).
      deny: [...files.map((f) => `Edit(/${f})`), ...folders.map((d) => `Edit(/${d}/**)`)].sort(),
    },
    env: { NODE_USE_ENV_PROXY: "1" },
  };
}

function worktree(x: Setup, lane: string): string {
  return join(realpathSync(x.w.owner.dir), ".lanes", "worktrees", lane);
}

function same(a: string, b: string): boolean {
  return realpathSync(a) === realpathSync(b);
}

/** The session's argv inside a herdr-app call. */
function herdrSession(c: StubCall): string[] {
  const i = c.argv.indexOf("--argv");
  assert.ok(i >= 0, `herdr-app call without --argv: ${c.argv.join(" ")}`);
  return JSON.parse(c.argv[i + 1] ?? "[]") as string[];
}

/** Checks the session's argv against what ADR 0007 says, and returns the port it carries. */
function checkSession(x: Setup, argv: string[], want: { lane: string; vars: string[]; name: string; mode: "auto" | "human"; prompt: string; bg?: boolean }): number {
  const port = /^LANES_PORT=(\d+)$/.exec(argv.find((a) => a.startsWith("LANES_PORT=")) ?? "")?.[1];
  assert.ok(port, `no LANES_PORT in ${JSON.stringify(argv)}`);
  // The lane's own npm and uv caches, which no program outside the sandbox uses: npx keeps runnable
  // installs in npm's cache and uv its environments in uv's, and the plugin's hooks, start and the
  // person run those outside the sandbox (security review of the push of c3347e1). Only the lane's
  // Bash commands get them, through CLAUDE_ENV_FILE: settings `env` would reach MCP servers and hooks.
  const envFile = /^CLAUDE_ENV_FILE=(.+)$/.exec(argv.find((a) => a.startsWith("CLAUDE_ENV_FILE=")) ?? "")?.[1] ?? "";
  assert.ok(envFile, `no CLAUDE_ENV_FILE in ${JSON.stringify(argv)}`);
  const laneCache = dirname(envFile);
  assert.equal(dirname(laneCache), join(x.w.root, "xdg-cache", "bmad-lanes", "lanes"), envFile);
  assert.equal(basename(envFile), "env.sh");
  const exports = readFileSync(envFile, "utf8");
  assert.match(exports, new RegExp(`^export npm_config_cache=${join(laneCache, "npm").replaceAll(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`, "m"));
  assert.match(exports, new RegExp(`^export UV_CACHE_DIR=${join(laneCache, "uv").replaceAll(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`, "m"));
  for (const own of [x.npmCache, x.uvCache]) assert.ok(!exports.includes(own) && !argv.join(" ").includes(own), `the person's cache ${own} reaches the lane`);
  const settings = argv[argv.indexOf("--settings") + 1] ?? "";
  assert.deepEqual(JSON.parse(settings), expectedPolicy(x, worktree(x, want.lane), laneCache), "the lane policy, with the lane's own caches, the main checkout's git folder and the lane's own");
  const expected = [
    "env",
    ...want.vars,
    `CLAUDE_ENV_FILE=${envFile}`,
    `LANES_PORT=${port}`,
    "claude",
    ...(want.bg ? ["--bg"] : []),
    "-n",
    want.name,
    ...(want.mode === "auto" ? ["--permission-mode", "auto"] : []),
    "--settings",
    settings,
    want.prompt,
  ];
  assert.deepEqual(argv, expected);
  return Number(port);
}

/** Nothing of the caller's environment but the named variables crosses on a command line. */
function noLeaks(calls: StubCall[]): void {
  for (const c of calls) {
    const text = JSON.stringify(c.argv);
    for (const leak of ["leaked", "LANES_TEST_CANARY", "GH_TOKEN", "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CODE_"]) {
      assert.ok(!text.includes(leak), `${c.tool} got ${leak} on its command line: ${text}`);
    }
  }
}

/** The environment a launcher ran with holds none of the caller session's variables. */
function noSessionVars(c: StubCall): void {
  for (const k of Object.keys(c.env)) {
    assert.ok(!/^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_)/.test(k), `${c.tool} inherited ${k}`);
  }
}

function lanesCalls(x: Setup): StubCall[] {
  return x.s.calls("npx");
}

function sessions(x: Setup): StubCall[] {
  return x.s.calls("claude").filter((c) => c.argv[0] !== "auth");
}

function opened(x: Setup): StubCall[] {
  return [...x.s.calls("herdr-app"), ...x.s.calls("tmux"), ...x.s.calls("osascript"), ...sessions(x)];
}

/** The string literal of an AppleScript `do script` or `write text`, unescaped. */
function appleScriptCommand(script: string): string {
  const m = /(?:do script|write text) "((?:[^"\\]|\\.)*)"/.exec(script);
  assert.ok(m, `no command in ${script}`);
  return (m[1] ?? "").replace(/\\(.)/g, "$1");
}

/** How sh splits a line into words. */
async function shellWords(x: Setup, line: string): Promise<string[]> {
  const r = await run("sh", ["-c", `set -- ${line}; for a in "$@"; do printf '%s\\0' "$a"; done`], { cwd: x.w.root });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.split("\0").slice(0, -1);
}

test("start: claims in the shell at origin/main's pin, then opens the build in a Herdr tab", TIMEOUT, async (t) => {
  const x = await setup(t);
  const claudeDir = join(x.w.root, "claude-x");
  const ghDir = join(x.w.root, "gh-x");
  x.s.behaviour.claude[claudeDir] = { loggedIn: true, email: "x@example.invalid", orgName: "Example Org" };
  x.s.behaviour.gh[ghDir] = "lane-x";
  await x.s.save();

  // Lane a exists, on an old branch whose own .lanes/lanes pins another release.
  const made = await run(process.execPath, [START, "lane", "a", "--json"], { cwd: x.w.owner.dir, env: x.w.env });
  assert.equal(made.code, 0, made.stdout + made.stderr);
  const lane = new Checkout(x.w, "a", worktree(x, "a"));
  await lane.git("switch", "-q", "-c", "someone/old-branch");
  const manifest = JSON.parse(await lane.read(".lanes/installed.json")) as Record<string, unknown>;
  await lane.write(".lanes/installed.json", JSON.stringify({ ...manifest, version: "0.9.9" }, null, 2));
  await lane.commitAll("An old branch, pinned to an old bmad-lanes");

  const r = await start(x, ["a", T.totals, "--terminal", "herdr", "--json"], {
    CLAUDE_CONFIG_DIR: claudeDir,
    GH_CONFIG_DIR: ghDir,
    GH_TOKEN: "leaked-gh-token",
    LANES_TEST_CANARY: "leaked-canary",
    ...SESSION_VARS,
  });
  assert.equal(r.code, 0, said(r));
  const j = r.json ?? {};
  assert.equal(j["ok"], true);

  // lanes runs at the version origin/main pins, in the lane, never the lane's own pin.
  const calls = lanesCalls(x);
  assert.deepEqual(calls.map(lanesVerb), ["heartbeat", "claim"]);
  for (const c of calls) {
    assert.ok(c.argv.includes(`--package=bmad-lanes@${VERSION}`), `npx ${c.argv.join(" ")}`);
    assert.ok(same(lanesFolder(c), worktree(x, "a")), `lanes ran in ${lanesFolder(c)}`);
    // A lane can write an .npmrc into its worktree, so npx never starts there (security review of 041b1e5).
    assert.ok(same(c.cwd, join(x.w.root, "xdg-cache", "bmad-lanes", "npx")), `npx ran in ${c.cwd}`);
  }
  assert.deepEqual(calls[1]?.argv.slice(-2), ["claim", T.totals]);
  assert.equal(await lane.branch(), BRANCH[T.totals], "the claim switched the lane to the ticket's branch");

  // The accounts: read under the caller's folders, before the claim.
  const order = x.s.calls().map((c) => (c.tool === "npx" ? `lanes ${lanesVerb(c)}` : `${c.tool} ${c.argv.slice(0, 2).join(" ")}`));
  assert.ok(order.indexOf("claude auth status") < order.indexOf("lanes claim"), order.join(" | "));
  assert.ok(order.indexOf("gh auth status") < order.indexOf("lanes claim"), order.join(" | "));
  assert.equal(x.s.calls("claude")[0]?.env["CLAUDE_CONFIG_DIR"], claudeDir);
  assert.equal(x.s.calls("gh")[0]?.env["GH_CONFIG_DIR"], ghDir);
  assert.deepEqual(j["accounts"], {
    claude: { configDir: claudeDir, signedIn: true, account: "x@example.invalid", org: "Example Org" },
    github: { configDir: ghDir, account: "lane-x" },
  });

  // One Herdr tab, in the lane, named after lane and ticket, running the build.
  const herdr = x.s.calls("herdr-app");
  assert.equal(herdr.length, 1);
  const call = herdr[0] as StubCall;
  const session = herdrSession(call);
  assert.deepEqual(call.argv, ["do", "tab.new", "--name", "a · ticket 2.1", "--folder", call.argv[5] ?? "", "--argv", JSON.stringify(session), "--focus", "false"]);
  assert.ok(same(call.argv[5] ?? "", worktree(x, "a")));
  const port = checkSession(x, session, {
    lane: "a",
    vars: [`CLAUDE_CONFIG_DIR=${claudeDir}`, `GH_CONFIG_DIR=${ghDir}`],
    name: "a · ticket 2.1",
    mode: "auto",
    prompt: `/bmad-build-auto ticket ${T.totals}`,
  });
  const beat = expectOk(await lane.lanes("heartbeat"), "heartbeat");
  assert.equal(port, beat.lane.port, "LANES_PORT is the claim's port");
  assert.equal(j["port"], port);
  noLeaks(x.s.calls());
  assert.equal(sessions(x).length, 0, "start opened the session through Herdr, not itself");
});

test("start: makes a missing lane, prints the accounts before it claims, and --dry-run writes nothing", TIMEOUT, async (t) => {
  const x = await setup(t);

  // --dry-run: no worktree, no claim, nothing opened; the accounts and the command are printed.
  const dry = await start(x, ["b", T.contract, "--terminal", "herdr", "--dry-run"]);
  assert.equal(dry.code, 0, said(dry));
  assert.equal(existsSync(worktree(x, "b")), false, "no worktree made");
  assert.equal(lanesCalls(x).some((c) => lanesVerb(c) === "claim" || lanesVerb(c) === "heartbeat"), false, "no claim, and no heartbeat, which can write");
  assert.deepEqual(opened(x), []);
  assert.match(dry.stdout, /Claude\s+lane-tester@example\.invalid/);
  assert.match(dry.stdout, /GitHub\s+lane-tester/);
  const laneB = laneIdFor(worktree(x, "b"));
  assert.ok(dry.stdout.includes(`LANES_PORT=${portFor(laneB, new Set())}`), dry.stdout);
  assert.ok(dry.stdout.includes("/bmad-build-auto ticket 1.1"), dry.stdout);
  const status = expectOk(await x.w.owner.lanes("status"), "status");
  assert.deepEqual(status.claims, []);

  const dryJson = await start(x, ["b", T.contract, "--dry-run", "--json"]);
  assert.equal(dryJson.code, 0, said(dryJson));
  assert.equal(dryJson.json?.["dryRun"], true);
  assert.deepEqual((dryJson.json?.["terminal"] as Record<string, unknown>)["opened"], false);
  assert.ok(dryJson.json?.["accounts"]);

  // For real: the lane is made, and the accounts are printed even when the claim is then refused.
  await x.s.reset();
  const r = await start(x, ["b", T.contract]);
  assert.equal(r.code, 0, said(r));
  assert.ok(existsSync(worktree(x, "b")), "the lane was made");
  const lines = r.stdout.split("\n");
  const claude = lines.findIndex((l) => /^\s*Claude\s/.test(l));
  const claim = lines.findIndex((l) => /^\s*claim\s/.test(l));
  assert.ok(claude >= 0 && claim > claude, r.stdout);
  assert.ok(r.stdout.includes("cd "), "with no terminal kind, start prints the command for a person to run");

  // A dry run on a lane that holds a claim reads status, never heartbeat, which can write a renewal.
  await x.s.reset();
  const dryHeld = await start(x, ["b", T.contract, "--dry-run"]);
  assert.equal(dryHeld.code, 0, said(dryHeld));
  assert.deepEqual(lanesCalls(x).map(lanesVerb), ["status"]);
  await x.s.reset();
  const dryOther = await start(x, ["b", T.badge, "--dry-run", "--json"]);
  assert.equal(dryOther.code, 3, `a dry run is refused as the real run would be: ${said(dryOther)}`);
  assert.match(String(dryOther.json?.["message"]), /1\.1/);
  assert.deepEqual(lanesCalls(x).map(lanesVerb), ["status"]);
  assert.deepEqual(opened(x), []);

  await x.s.reset();
  const held = await start(x, ["c", T.contract]);
  assert.equal(held.code, 3, said(held));
  assert.match(held.stdout, /Claude\s+lane-tester@example\.invalid/, "printed before the claim was refused");
});

test("start: a claim lanes refuses or cannot make opens nothing and exits with lanes' code", TIMEOUT, async (t) => {
  const x = await setup(t);
  const first = await start(x, ["a", T.totals, "--json"]);
  assert.equal(first.code, 0, said(first));

  await x.s.reset();
  const held = await start(x, ["b", T.totals, "--terminal", "herdr", "--json"]);
  assert.equal(held.code, 3, said(held));
  assert.equal((held.json?.["lanes"] as Record<string, unknown>)["reason"], "held");
  assert.deepEqual(opened(x), []);

  await x.s.reset();
  await rename(x.w.origin, `${x.w.origin}.gone`);
  const gone = await start(x, ["b", T.badge, "--terminal", "herdr", "--json"]);
  assert.equal(gone.code, 4, said(gone));
  assert.equal(gone.json?.["ok"], false);
  assert.deepEqual(opened(x), []);
  assert.equal(lanesCalls(x).some((c) => lanesVerb(c) === "claim"), false);
});

test("start: a lane holding another ticket, held or landing, is refused before any claim", TIMEOUT, async (t) => {
  const x = await setup(t);
  assert.equal((await start(x, ["a", T.totals])).code, 0);
  const lane = new Checkout(x.w, "a", worktree(x, "a"));

  await x.s.reset();
  const other = await start(x, ["a", T.badge, "--terminal", "herdr", "--json"]);
  assert.equal(other.code, 3, said(other));
  assert.match(String(other.json?.["message"]), /2\.1/);
  assert.deepEqual(lanesCalls(x).map(lanesVerb), ["heartbeat"]);
  assert.deepEqual(opened(x), []);

  await x.s.reset();
  const again = await start(x, ["a", T.totals, "--terminal", "herdr"]);
  assert.equal(again.code, 0, `the same ticket reopens the session on its claim: ${said(again)}`);
  assert.equal(x.s.calls("herdr-app").length, 1);

  await lane.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  expectOk(await lane.lanes("land"), "land");
  await x.s.reset();
  const landing = await start(x, ["a", T.badge, "--terminal", "herdr", "--json"]);
  assert.equal(landing.code, 3, `a landing claim keeps the lane: ${said(landing)}`);
  assert.match(String(landing.json?.["message"]), /2\.1/);
  assert.deepEqual(opened(x), []);
});

test("start --human: a person's claim, bmad-build, and the person's own permission mode", TIMEOUT, async (t) => {
  const x = await setup(t);
  const r = await start(x, ["a", T.contract, "--human", "--terminal", "herdr", "--json"]);
  assert.equal(r.code, 0, said(r));
  const claim = lanesCalls(x).find((c) => lanesVerb(c) === "claim");
  assert.deepEqual(claim?.argv.slice(-3), ["claim", T.contract, "--human"]);
  assert.equal((r.json?.["claim"] as Record<string, unknown>)["human"], true);
  checkSession(x, herdrSession(x.s.calls("herdr-app")[0] as StubCall), {
    lane: "a",
    vars: [],
    name: "a · ticket 1.1",
    mode: "human",
    prompt: `/bmad-build ticket ${T.contract}`,
  });
  // A lane whose folder was removed without `git worktree prune` leaves its record. A worktree add
  // or a claim prunes it, but a dry run or --loop on an existing lane does neither, and the policy
  // still names its pointer files (security review of d5efcb0).
  const gone = await run(process.execPath, [START, "lane", "gone", "--json"], { cwd: x.w.owner.dir, env: x.w.env });
  assert.equal(gone.code, 0, gone.stdout + gone.stderr);
  await (await import("node:fs/promises")).rm(worktree(x, "gone"), { recursive: true, force: true });
  const dry = await start(x, ["a", T.contract, "--human", "--dry-run", "--json"]);
  assert.equal(dry.code, 0, said(dry));
  assert.ok(existsSync(join(x.gitDir, "worktrees", "gone")), "the stale record is still there");
  checkSession(x, (dry.json?.["session"] as { argv: string[] }).argv, {
    lane: "a",
    vars: [],
    name: "a · ticket 1.1",
    mode: "human",
    prompt: `/bmad-build ticket ${T.contract}`,
  });
});

test("start: tmux, in the current session or a detached session `lanes`, without the caller session's variables", TIMEOUT, async (t) => {
  const x = await setup(t);
  const wt = worktree(x, "a");

  const inside = await start(x, ["a", T.totals, "--terminal", "tmux"], { TMUX: "/tmp/tmux-test/default,1,0", ...SESSION_VARS });
  assert.equal(inside.code, 0, said(inside));
  let tmux = x.s.calls("tmux");
  assert.equal(tmux.length, 1);
  assert.deepEqual(tmux[0]?.argv.slice(0, 5), ["new-window", "-c", tmux[0]?.argv[2], "-n", "a · 2.1"]);
  assert.ok(same(tmux[0]?.argv[2] ?? "", wt));
  checkSession(x, tmux[0]?.argv.slice(5) ?? [], { lane: "a", vars: [], name: "a · ticket 2.1", mode: "auto", prompt: "/bmad-build-auto ticket 2.1" });
  noSessionVars(tmux[0] as StubCall);

  // Outside tmux, with no session `lanes`: start makes one, detached, which may start the server.
  await x.s.reset();
  x.s.behaviour.exit.tmux = { "has-session": 1 };
  await x.s.save();
  const fresh = await start(x, ["a", T.totals, "--terminal", "tmux"], { TMUX: undefined, ...SESSION_VARS });
  assert.equal(fresh.code, 0, said(fresh));
  tmux = x.s.calls("tmux");
  assert.deepEqual(tmux.map((c) => c.argv[0]), ["has-session", "new-session"]);
  assert.deepEqual(tmux[0]?.argv, ["has-session", "-t", "=lanes"]);
  assert.deepEqual(tmux[1]?.argv.slice(0, 8), ["new-session", "-d", "-s", "lanes", "-c", tmux[1]?.argv[5], "-n", "a · 2.1"]);
  checkSession(x, tmux[1]?.argv.slice(8) ?? [], { lane: "a", vars: [], name: "a · ticket 2.1", mode: "auto", prompt: "/bmad-build-auto ticket 2.1" });
  for (const c of tmux) noSessionVars(c);
  assert.match(fresh.stdout, /tmux attach -t lanes/);

  await x.s.reset();
  x.s.behaviour.exit.tmux = { "has-session": 0 };
  await x.s.save();
  const second = await start(x, ["a", T.totals, "--terminal", "tmux"], { TMUX: undefined });
  assert.equal(second.code, 0, said(second));
  tmux = x.s.calls("tmux");
  assert.deepEqual(tmux.map((c) => c.argv[0]), ["has-session", "new-window"]);
  assert.deepEqual(tmux[1]?.argv.slice(0, 7), ["new-window", "-t", "=lanes:", "-c", tmux[1]?.argv[4], "-n", "a · 2.1"]);
  noLeaks(x.s.calls());
});

test("start: iterm and terminal through osascript, and bg through claude --bg in the lane", TIMEOUT, async (t) => {
  const x = await setup(t);
  const wt = worktree(x, "a");
  const claudeDir = join(x.w.root, "claude-x");
  x.s.behaviour.claude[claudeDir] = { loggedIn: true, email: "x@example.invalid" };
  await x.s.save();

  for (const [kind, app] of [["iterm", "iTerm"], ["terminal", "Terminal"]] as const) {
    await x.s.reset();
    const r = await start(x, ["a", T.totals, "--terminal", kind], { CLAUDE_CONFIG_DIR: claudeDir, ...SESSION_VARS });
    assert.equal(r.code, 0, `${kind}: ${said(r)}`);
    const osa = x.s.calls("osascript");
    assert.equal(osa.length, 1, kind);
    assert.equal(osa[0]?.argv[0], "-e");
    const script = osa[0]?.argv[1] ?? "";
    assert.ok(script.includes(`tell application "${app}"`), script);
    const line = appleScriptCommand(script);
    const [cd, rest] = line.split(" && ", 2);
    assert.deepEqual(await shellWords(x, cd ?? ""), ["cd", (await shellWords(x, cd ?? ""))[1]]);
    assert.ok(same((await shellWords(x, cd ?? ""))[1] ?? "", wt), line);
    checkSession(x, await shellWords(x, rest ?? ""), { lane: "a", vars: [`CLAUDE_CONFIG_DIR=${claudeDir}`], name: "a · ticket 2.1", mode: "auto", prompt: "/bmad-build-auto ticket 2.1" });
  }

  await x.s.reset();
  const bg = await start(x, ["a", T.totals, "--terminal", "bg", "--json"], { CLAUDE_CONFIG_DIR: claudeDir, ...SESSION_VARS });
  assert.equal(bg.code, 0, said(bg));
  const ran = sessions(x);
  assert.equal(ran.length, 1);
  const c = ran[0] as StubCall;
  assert.ok(same(c.cwd, wt), `claude --bg ran in ${c.cwd}`);
  assert.equal(c.env["LANES_PORT"], String(bg.json?.["port"]));
  assert.equal(c.env["CLAUDE_CONFIG_DIR"], claudeDir);
  noSessionVars(c);
  const terminal = bg.json?.["terminal"] as Record<string, unknown>;
  assert.match(String(terminal["detail"]), /lanes-stub-1/, "start passes on the id claude attach takes");
  const session = bg.json?.["session"] as { argv: string[] };
  checkSession(x, session.argv, { lane: "a", vars: [`CLAUDE_CONFIG_DIR=${claudeDir}`], name: "a · ticket 2.1", mode: "auto", prompt: "/bmad-build-auto ticket 2.1", bg: true });
  assert.deepEqual(c.argv, session.argv.slice(session.argv.indexOf("claude") + 1));
  noLeaks(x.s.calls());
});

test("start: when macOS has not let this shell's app control iTerm or Terminal, start says where to allow it", TIMEOUT, async (t) => {
  const x = await setup(t);
  for (const [kind, app] of [["iterm", "iTerm"], ["terminal", "Terminal"]] as const) {
    // What osascript printed, measured 2026-12-17 (S3), with Herdr Core's Automation switch for iTerm off.
    x.s.behaviour.exit.osascript = 1;
    x.s.behaviour.stderr.osascript = `31:47: execution error: Not authorized to send Apple events to ${app}. (-1743)\n`;
    await x.s.save();
    const r = await start(x, ["a", T.totals, "--terminal", kind, "--json"]);
    assert.equal(r.code, 1, said(r));
    const message = String(r.json?.["message"]);
    assert.match(message, new RegExp(`macOS has not allowed the app this shell runs in to control ${app}`), message);
    assert.match(message, new RegExp(`System Settings › Privacy & Security › Automation, switch ${app} on under that app`), message);
    assert.match(message, /Not authorized to send Apple events to .*\(-1743\)/, "osascript's own words are kept");
  }
  const lane = new Checkout(x.w, "a", worktree(x, "a"));
  assert.equal(expectOk(await lane.lanes("heartbeat"), "heartbeat").claim.state, "held", "the claim stays held");
});

test("start: a terminal that cannot open leaves the claim held and prints the command", TIMEOUT, async (t) => {
  const x = await setup(t);
  x.s.behaviour.exit["herdr-app"] = 1;
  await x.s.save();
  const r = await start(x, ["a", T.totals, "--terminal", "herdr"]);
  assert.equal(r.code, 1, said(r));
  assert.ok(r.stdout.includes("claude -n") && r.stdout.includes("LANES_PORT="), r.stdout);
  const lane = new Checkout(x.w, "a", worktree(x, "a"));
  const beat = expectOk(await lane.lanes("heartbeat"), "heartbeat");
  assert.equal(beat.claim.ticket, T.totals);
  assert.equal(beat.claim.state, "held");
});

test("start --loop: refused while the lane holds a claim; otherwise claims nothing and runs the dev agent's loop", TIMEOUT, async (t) => {
  const x = await setup(t);
  assert.equal((await start(x, ["a", T.totals])).code, 0);
  await x.s.reset();
  const busy = await start(x, ["a", "--loop", "--terminal", "herdr", "--json"]);
  assert.equal(busy.code, 3, said(busy));
  assert.match(String(busy.json?.["message"]), /2\.1/);
  assert.deepEqual(opened(x), []);

  await x.s.reset();
  const r = await start(x, ["b", "--loop", "--terminal", "herdr", "--json"]);
  assert.equal(r.code, 0, said(r));
  // Lane b is new, so it holds nothing and start asks lanes nothing: the loop claims each ticket itself.
  assert.deepEqual(lanesCalls(x).map(lanesVerb), []);
  const port = checkSession(x, herdrSession(x.s.calls("herdr-app")[0] as StubCall), {
    lane: "b",
    vars: [],
    name: "b · loop",
    mode: "auto",
    prompt: "/bmad-agent-dev UNATTENDED",
  });
  assert.equal(port, portFor(laneIdFor(worktree(x, "b")), new Set()), "derived from the lane id, so it stays the same from ticket to ticket");
  assert.equal(x.s.calls("herdr-app")[0]?.argv[3], "b · loop");
});

test("start: stops before the claim when the Claude folder is not signed in, and warns when GitHub is not", TIMEOUT, async (t) => {
  const x = await setup(t);
  const out = join(x.w.root, "claude-out");
  const r = await start(x, ["a", T.totals, "--terminal", "herdr", "--json"], { CLAUDE_CONFIG_DIR: out });
  assert.equal(r.code, 1, said(r));
  assert.match(String(r.json?.["message"]), /not signed in/);
  assert.equal(lanesCalls(x).some((c) => lanesVerb(c) === "claim"), false);
  assert.deepEqual(opened(x), []);

  await x.s.reset();
  x.s.behaviour.gh = {};
  await x.s.save();
  const gh = await start(x, ["a", T.totals, "--json"]);
  assert.equal(gh.code, 0, said(gh));
  assert.deepEqual((gh.json?.["accounts"] as Record<string, unknown>)["github"], { configDir: null, account: null });
  assert.ok((gh.json?.["notes"] as string[]).some((n) => /GitHub/.test(n)), JSON.stringify(gh.json?.["notes"]));
});

test("start: when nothing chose a terminal, it says how to have one opened; a choice of none gets no such note", TIMEOUT, async (t) => {
  const x = await setup(t);
  // lanes-todo's field test, 2026-12-17: started in Herdr with no --terminal, the owner pasted each
  // printed command into a new tab by hand, not knowing that start could open the tab itself.
  const hint = (n: string) => /--terminal herdr, tmux, iterm, terminal or bg/.test(n) && /LANES_TERMINAL/.test(n);
  const bare = await start(x, ["a", T.totals, "--json"]);
  assert.equal(bare.code, 0, said(bare));
  assert.ok((bare.json?.["notes"] as string[]).some(hint), JSON.stringify(bare.json?.["notes"]));
  const shown = await start(x, ["a", T.totals]);
  assert.equal(shown.code, 0, said(shown));
  assert.match(shown.stdout, /^note: .*--terminal herdr, tmux, iterm, terminal or bg/m, "a person sees it too");

  for (const [args, env] of [[["--terminal", "none"], {}], [[], { LANES_TERMINAL: "none" }]] as const) {
    const chosen = await start(x, ["a", T.totals, ...args, "--json"], env);
    assert.equal(chosen.code, 0, said(chosen));
    assert.ok(!(chosen.json?.["notes"] as string[]).some(hint), `none chosen by ${JSON.stringify(args.length ? args : env)} still got the note`);
  }
});

test("start: the terminal comes from --terminal, else LANES_TERMINAL, else none; bad arguments are errors", TIMEOUT, async (t) => {
  const x = await setup(t);
  const fromEnv = await start(x, ["a", T.totals], { LANES_TERMINAL: "herdr" });
  assert.equal(fromEnv.code, 0, said(fromEnv));
  assert.equal(x.s.calls("herdr-app").length, 1);

  for (const args of [
    ["a", T.totals, "--terminal", "kitty"],
    ["a"],
    ["a", T.totals, "--auto", "--human"],
    ["a", T.totals, "--loop"],
    ["a", "--loop", "--human"],
    ["../x", T.totals],
  ]) {
    await x.s.reset();
    const bad = await start(x, [...args, "--json"]);
    assert.equal(bad.code, 1, `${args.join(" ")}: ${said(bad)}`);
    assert.equal(bad.json?.["ok"], false);
    assert.equal(lanesCalls(x).some((c) => lanesVerb(c) === "claim"), false, args.join(" "));
    assert.deepEqual(opened(x), [], args.join(" "));
  }
  const kitty = await start(x, ["a", T.totals, "--terminal", "kitty", "--json"]);
  assert.match(String(kitty.json?.["message"]), /herdr, tmux, iterm, terminal, bg, none/);
});

test("start: refuses a lane whose git pointers disagree with the main checkout's records, and a main .git with a commondir", TIMEOUT, async (t) => {
  // Before 1.1.0 nothing kept a lane's agent from rewriting these, and git outside the sandbox
  // follows them to a config of the lane's choosing (security review of fea5a7c).
  const x = await setup(t);
  assert.equal((await start(x, ["a", T.totals])).code, 0);
  const wt = worktree(x, "a");
  const dotGit = join(wt, ".git");
  const original = await (await import("node:fs/promises")).readFile(dotGit, "utf8");
  const elsewhere = join(x.w.root, "elsewhere");
  await cp(join(x.gitDir, "worktrees", "a"), elsewhere, { recursive: true });

  const disagree = /git pointers of .* disagree with the main checkout's record/;
  const cases: Array<[string, () => Promise<void>, () => Promise<void>, RegExp]> = [
    ["the lane's .git file", () => writeFile(dotGit, `gitdir: ${elsewhere}\n`), () => writeFile(dotGit, original), disagree],
    [
      "the lane's commondir",
      () => writeFile(join(x.gitDir, "worktrees", "a", "commondir"), `${join(x.w.root, "fake-common")}\n`),
      () => writeFile(join(x.gitDir, "worktrees", "a", "commondir"), "../..\n"),
      disagree,
    ],
    // git takes the whole file, less trailing CR and LF: padding or a second line is not its pointer.
    ["a .git file with trailing spaces", () => writeFile(dotGit, `${original.trimEnd()}  \n`), () => writeFile(dotGit, original), disagree],
    ["a .git file with a second line", () => writeFile(dotGit, `${original.trimEnd()}\ngitdir: ${elsewhere}\n`), () => writeFile(dotGit, original), disagree],
    [
      "a commondir in the main .git",
      () => writeFile(join(x.gitDir, "commondir"), `${join(x.w.root, "fake-common")}\n`),
      () => removeFile(join(x.gitDir, "commondir")),
      /commondir exists, and git never writes one/,
    ],
  ];
  for (const [what, plant, undo, why] of cases) {
    await plant();
    await x.s.reset();
    const r = await start(x, ["a", T.totals, "--terminal", "herdr", "--json"]);
    await undo();
    assert.equal(r.code, 1, `${what}: ${said(r)}`);
    assert.match(String(r.json?.["message"]), why, what);
    assert.deepEqual(lanesCalls(x), [], `${what}: no lanes ran in the lane`);
    assert.deepEqual(opened(x), [], what);
  }
  // Every lane the main checkout records is checked, not only the one being started.
  await writeFile(dotGit, `gitdir: ${elsewhere}\n`);
  await x.s.reset();
  const other = await start(x, ["b", T.badge, "--terminal", "herdr", "--json"]);
  await writeFile(dotGit, original);
  assert.equal(other.code, 1, `another lane, with lane a tampered: ${said(other)}`);
  assert.match(String(other.json?.["message"]), /git pointers of .*worktrees\/a disagree/);
  assert.equal(existsSync(worktree(x, "b")), false, "nothing made");
  assert.deepEqual(opened(x), []);

  // start runs only in the main checkout, never inside a lane, where a lane's agent could have made a
  // repository of its own whose config git would obey: this one's uploadpack runs on a fetch
  // (security review of d5efcb0). The planted command only touches a marker.
  const nested = join(wt, "sub");
  const marker = join(x.w.root, "uploadpack-ran");
  await check("git", ["init", "-q", nested], { cwd: x.w.root, env: x.w.env });
  await check("git", ["-C", nested, "remote", "add", "origin", x.w.origin], { cwd: x.w.root, env: x.w.env });
  await check("git", ["-C", nested, "config", "remote.origin.uploadpack", `touch ${JSON.stringify(marker)} && git-upload-pack`], { cwd: x.w.root, env: x.w.env });
  for (const cwd of [wt, nested]) {
    await x.s.reset();
    const inside = await run(process.execPath, [START, "start", "b", T.badge, "--terminal", "herdr", "--json"], { cwd, env: startEnv(x) });
    assert.equal(inside.code, 1, `from ${cwd}: exit ${inside.code} ${inside.stdout}${inside.stderr}`);
    assert.match(inside.stdout, /start runs in the main checkout, not inside a lane/);
    assert.equal(existsSync(marker), false, `from ${cwd}: no git ran under a lane's config`);
    assert.equal(existsSync(worktree(x, "b")), false);
    assert.deepEqual(opened(x), []);
  }
  await (await import("node:fs/promises")).rm(nested, { recursive: true, force: true });

  await x.s.reset();
  assert.equal((await start(x, ["a", T.totals])).code, 0, "with the pointers put back, the lane starts again");
});

async function removeFile(path: string): Promise<void> {
  await (await import("node:fs/promises")).rm(path, { force: true });
}

test("start: refuses a project whose origin/main pins a bmad-lanes older than 1.1.0", TIMEOUT, async (t) => {
  // A lane's rules (LANES_PORT, subagent workers) and its lanes' own snapshots under the policy come
  // with 1.1.0; the lane runs the version origin/main pins.
  const x = await setup(t);
  const manifest = JSON.parse(await x.w.owner.read(".lanes/installed.json")) as Record<string, unknown>;
  await x.w.owner.write(".lanes/installed.json", JSON.stringify({ ...manifest, version: "1.0.3" }, null, 2));
  await x.w.owner.commitAll("Pin bmad-lanes 1.0.3");
  await x.w.owner.git("push", "-q", "--no-verify", "origin", "main");
  const r = await start(x, ["a", T.totals, "--terminal", "herdr", "--json"]);
  assert.equal(r.code, 1, said(r));
  const message = String(r.json?.["message"]);
  assert.match(message, /pins bmad-lanes 1\.0\.3/);
  assert.match(message, /1\.1\.0 or later/);
  assert.match(message, /bmad-lanes@\S+ update/);
  assert.deepEqual(lanesCalls(x), []);
  assert.deepEqual(opened(x), []);
  assert.equal(existsSync(worktree(x, "a")), false, "nothing made");
});

test("lanes in a lane: with the clone's snapshot cache closed to it, as the lane policy closes it, lanes snapshots the plan for itself", TIMEOUT, async (t) => {
  // The cache is read by lanes outside the sandbox (the plugin's hooks, start, the person), so a
  // lane must not write it (security review of 041b1e5). lanes in the lane then works without it.
  const x = await setup(t);
  const made = await run(process.execPath, [START, "lane", "a", "--json"], { cwd: x.w.owner.dir, env: x.w.env });
  assert.equal(made.code, 0, made.stdout + made.stderr);
  const lane = new Checkout(x.w, "a", worktree(x, "a"));
  const cache = join(x.gitDir, "lanes");
  await (await import("node:fs/promises")).rm(cache, { recursive: true, force: true });
  await mkdir(cache, { mode: 0o500 });
  try {
    const ready = expectOk(await lane.lanes("ready"), "ready");
    assert.ok(ready.ready.some((r) => r.ticket === T.totals), JSON.stringify(ready.ready));
    expectOk(await lane.lanes("claim", T.totals), "claim");
    expectOk(await lane.lanes("status"), "status");
    assert.deepEqual(await readdir(cache), [], "nothing was written to the cache");
  } finally {
    await chmod(cache, 0o700);
  }
  // Outside the sandbox, the cache fills as before.
  expectOk(await lane.lanes("ready"), "ready");
  assert.deepEqual(await readdir(cache), ["snapshots"]);
});

test("lanes: a stored object whose content does not match its id is refused, and none of it runs", TIMEOUT, async (t) => {
  // git returns an object's stored content without checking it against its id (measured: cat-file,
  // show and archive all did), and a lane writes the clone's object store to commit. lanes runs the
  // tickets.py it extracts outside the sandbox too, so it checks every object on the way from the
  // commit (security review of the push of c3347e1). The forged script only touches a marker.
  const x = await setup(t);
  const marker = join(x.w.root, "forged-tickets-ran");
  const blob = (await x.w.owner.git("rev-parse", "origin/main:_bmad/method/scripts/tickets.py")).trim();
  const loose = join(x.gitDir, "objects", blob.slice(0, 2), blob.slice(2));
  assert.ok(existsSync(loose), "the test world keeps the blob loose");
  const body = Buffer.from(`import pathlib\npathlib.Path(${JSON.stringify(marker)}).touch()\nprint("{}")\n`);
  await chmod(loose, 0o644);
  await writeFile(loose, deflateSync(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])));
  assert.equal((await x.w.owner.git("cat-file", "-p", blob)).includes("forged-tickets-ran"), true, "git itself hands back the forged content");

  const r = await x.w.owner.lanes("ready");
  assert.equal(r.code, 1, explain(r));
  assert.match(String((r.json as { message?: string } | undefined)?.message), new RegExp(`object ${blob} .* does not match its id`));
  assert.equal(existsSync(marker), false, "the forged tickets.py never ran");
  assert.equal(existsSync(join(x.gitDir, "lanes", "snapshots", (await x.w.owner.git("rev-parse", "origin/main")).trim())), false, "and no snapshot was kept");
});

test("start: the installer's help lists start", async () => {
  const r = await run(process.execPath, [START, "--help"], { cwd: REPO_ROOT });
  assert.match(r.stdout, /^\s+start <lane> <ticket>/m);
  assert.match(r.stdout, /--loop/);
});
