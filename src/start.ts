/**
 * `bmad-lanes start <lane> <ticket>` and `start <lane> --loop` (ADR 0007): a lane started with one
 * command, which claims in the shell before any session opens, so a refusal stays here.
 *
 * In order: read the bmad-lanes version origin/main pins; read the Claude and GitHub accounts the
 * lane will run as, and stop if Claude is not signed in; find the lane's worktree, or make it;
 * refuse a lane that holds a claim on another ticket, held or landing; claim; then open the
 * session in the chosen terminal, under the lane policy. Every `lanes` call runs the pinned
 * version through npx, never the lane's own `.lanes/lanes`: a lane left on an old ticket's branch
 * keeps that branch's pin, which once misread a landed claim (S1).
 */

import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Claim, ClaimOutput, HeartbeatOutput, StatusOutput } from "./contract.ts";
import { EXIT } from "./contract.ts";
import { Failed } from "./errors.ts";
import { Git } from "./git.ts";
import { MANIFEST, WORKTREES } from "./install.ts";
import { laneIdFor, portFor } from "./lane.ts";
import { VERSION } from "./package-info.ts";
import { lanePolicy } from "./lane-policy.ts";
import { firstLine, run } from "./proc.ts";
import { byHand, isTerminalKind, openTerminal, shellLine, shellQuote, TERMINALS, type Opened, type Session, type TerminalKind } from "./terminals.ts";
import { NAME, newLane } from "./worktree.ts";

const TICKET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * The first bmad-lanes whose lanes and rules a lane relies on: `LANES_PORT` and subagent workers in
 * the rules, and lanes' own snapshots where the policy closes the cache. The lane runs the version
 * origin/main pins, so that pin must be this one or later.
 */
const START_SINCE = [1, 1, 0] as const;

function atLeast(version: string, min: readonly [number, number, number]): boolean {
  const [a = 0, b = 0, c = 0] = version.split("-")[0]?.split(".").map(Number) ?? [];
  return a !== min[0] ? a > min[0] : b !== min[1] ? b > min[1] : c >= min[2];
}

/**
 * The folder npx runs from: the user's own (`~/.cache/bmad-lanes/npx`, mode 0700), as the plugin's
 * hooks use, never the lane's worktree, where a lane's agent could leave an `.npmrc` that picks npm's
 * registry for the next run outside the sandbox. lanes then changes into the worktree.
 */
async function npxHome(): Promise<string> {
  const dir = join(cacheHome(), "npx");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await stat(dir);
  if ((typeof process.getuid === "function" && st.uid !== process.getuid()) || (st.mode & 0o077) !== 0) {
    throw new Failed("error", `${dir} must belong to you alone (mode 0700) for start to run npx from it`);
  }
  const pkg = join(dir, "package.json");
  if (!existsSync(pkg)) await writeFile(pkg, '{ "private": true, "description": "bmad-lanes runs npx from here" }\n', { mode: 0o600 });
  return dir;
}

export interface StartOptions {
  lane: string;
  /** The ticket's ref, such as `1.2`; null for `--loop`. */
  ticket: string | null;
  loop: boolean;
  human: boolean;
  /** `--terminal`; else LANES_TERMINAL; else `none`. */
  terminal: string | undefined;
  initiative: string | undefined;
  dryRun: boolean;
  /** Prints one line of progress as it happens, so a person sees the accounts before the claim. */
  say: (line: string) => void;
}

export interface Accounts {
  claude: { configDir: string | null; signedIn: boolean; account: string | null; org: string | null };
  github: { configDir: string | null; account: string | null };
}

export interface StartResult {
  ok: boolean;
  command: "start";
  dryRun: boolean;
  lane: string;
  ticket: string | null;
  loop: boolean;
  mode: "auto" | "human";
  /** The bmad-lanes version origin/main pins, which every `lanes` call ran. */
  version: string | null;
  worktree: { path: string; made: boolean } | null;
  accounts: Accounts | null;
  port: number | null;
  claim: Claim | null;
  session: { name: string; argv: string[]; line: string } | null;
  terminal: Opened | null;
  notes: string[];
  message?: string;
  /** What `lanes` printed when it refused or failed. */
  lanes?: Record<string, unknown>;
}

/** `start` stopped: nothing was opened. `code` is the exit code, and `result` says how far it got. */
export class StartStopped extends Error {
  readonly code: number;
  readonly result: StartResult;

  constructor(code: number, message: string, result: StartResult) {
    super(message);
    this.code = code;
    this.result = { ...result, ok: false, message };
  }
}

interface LanesReply {
  code: number | null;
  json: Record<string, unknown> | undefined;
  stderr: string;
}

/** `lanes <args>` at `version`, in the worktree, with npx run from the user's own folder. */
async function lanesAt(version: string, worktree: string, args: string[]): Promise<LanesReply> {
  const home = await npxHome();
  let r;
  try {
    r = await run("npx", ["--yes", `--package=bmad-lanes@${version}`, "--", "sh", "-c", 'cd "$1" && shift && exec lanes "$@"', "sh", worktree, ...args], { cwd: home });
  } catch {
    throw new Failed("error", "cannot run npx: Node.js's npm must be on PATH");
  }
  let json: Record<string, unknown> | undefined;
  try {
    const x: unknown = JSON.parse(r.stdout.trim());
    json = typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined;
  } catch {
    json = undefined;
  }
  return { code: r.code, json, stderr: r.stderr };
}

/** The version origin/main pins, read as data from its `.lanes/installed.json`. */
async function pinnedOnMain(git: Git): Promise<string> {
  const r = await git.run(["show", `refs/remotes/origin/main:${MANIFEST}`]);
  if (r.code !== 0) throw new Failed("error", `bmad-lanes is not on origin/main yet: land the files \`bmad-lanes install\` wrote, then start lanes`);
  let version: unknown;
  try {
    version = (JSON.parse(r.stdout) as { version?: unknown }).version;
  } catch {
    version = undefined;
  }
  if (typeof version !== "string" || !SEMVER.test(version)) throw new Failed("error", `${MANIFEST} on origin/main names no bmad-lanes version`);
  return version;
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/**
 * Checks that git in the clone follows no pointer a lane could have rewritten before 1.1.0's policy
 * closed them: no `commondir` in the main checkout's git folder, where git never writes one. Git
 * would follow it to another git folder's config, so this runs before any git does.
 */
function checkMainGitDir(gitDir: string): void {
  if (existsSync(join(gitDir, "commondir"))) {
    throw new Failed(
      "error",
      `${join(gitDir, "commondir")} exists, and git never writes one in a main checkout's git folder: it points this clone's git at another git folder, and so at another config. Look at it and remove it, then start lanes`,
    );
  }
}

/**
 * A pointer file's path as git reads one: the whole file less its trailing CR and LF, after
 * `prefix`. Anything else (padding, a second line, a missing prefix) is not a pointer git follows
 * there, so it is no pointer here either.
 */
function pointer(text: string, prefix: string): string | null {
  const body = text.replace(/[\r\n]+$/, "");
  if (!body.startsWith(prefix)) return null;
  const path = body.slice(prefix.length);
  return path !== "" && !/[\r\n]/.test(path) && path === path.trim() ? path : null;
}

async function readPointer(file: string, prefix = ""): Promise<string | null> {
  try {
    return pointer(await readFile(file, "utf8"), prefix);
  } catch {
    return null;
  }
}

/**
 * Every worktree's git folder the main checkout records, each checked as files, never through git
 * in a worktree, whose `.git` file a lane could have rewritten before 1.1.0: the worktree's `.git`
 * file names the record, and the record's `commondir` leads back to `gitDir`. A record whose
 * worktree is gone is skipped, as `git worktree prune` would remove it. Returns each worktree's
 * `.git` path, resolved, with its record.
 */
/** Every folder under `<gitDir>/worktrees`, whatever state its record is in. */
async function recordFolders(gitDir: string): Promise<string[]> {
  const records = join(gitDir, "worktrees");
  try {
    return (await readdir(records)).map((n) => join(records, n));
  } catch {
    return [];
  }
}

async function checkedRecords(gitDir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const d of await recordFolders(gitDir)) {
    const back = await readPointer(join(d, "gitdir"));
    if (back === null) continue;
    const dotGit = resolve(d, back);
    if (!existsSync(dotGit)) continue;
    const points = await readPointer(dotGit, "gitdir: ");
    const common = await readPointer(join(d, "commondir"));
    const worktree = dotGit.replace(/\/\.git$/, "");
    if (points === null || common === null || real(resolve(worktree, points)) !== real(d) || real(resolve(d, common)) !== real(gitDir)) {
      throw new Failed(
        "error",
        `the git pointers of ${worktree} disagree with the main checkout's record of it, ${d}: git outside the sandbox would follow them to another git folder, and so to another config. Look at that lane, or remove it with git worktree remove --force, then start again`,
      );
    }
    out.set(real(dotGit), d);
  }
  return out;
}

/** The user's own cache folder for bmad-lanes: `$XDG_CACHE_HOME/bmad-lanes`, else `~/.cache/bmad-lanes`. */
function cacheHome(): string {
  return join(process.env["XDG_CACHE_HOME"] || join(homedir(), ".cache"), "bmad-lanes");
}

/**
 * The lane's own cache folder, `<cache home>/lanes/<key of its worktree>`. Its `npm` and `uv`
 * folders are the only caches the lane may write; its `env.sh`, which points the lane's Bash
 * commands at them, stays out of the lane's reach.
 */
function laneCacheOf(worktree: string): string {
  return join(cacheHome(), "lanes", createHash("sha256").update(real(worktree)).digest("hex").slice(0, 16));
}

async function writeLaneCache(dir: string, worktree: string): Promise<string> {
  for (const d of [dir, join(dir, "npm"), join(dir, "uv")]) await mkdir(d, { recursive: true, mode: 0o700 });
  const file = join(dir, "env.sh");
  const lines = [
    `# Written by bmad-lanes start for the lane at ${worktree}: its own npm and uv caches, which`,
    "# Claude Code gives its Bash commands alone (CLAUDE_ENV_FILE). No program outside the sandbox uses them.",
    `export npm_config_cache=${shellQuote(join(dir, "npm"))}`,
    `export UV_CACHE_DIR=${shellQuote(join(dir, "uv"))}`,
  ];
  await writeFile(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  return file;
}

/** The git folder of the checkout `cwd` is in, found by reading files: the nearest `.git` folder above it. */
function gitFolderAbove(cwd: string): string | null {
  for (let dir = real(cwd); ; dir = resolve(dir, "..")) {
    const candidate = join(dir, ".git");
    try {
      if (statSync(candidate).isDirectory()) return candidate;
    } catch {
      // not here
    }
    if (dir === resolve(dir, "..")) return null;
  }
}

function originHost(url: string): string {
  return /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[/:]/i.exec(url.trim())?.[1] ?? "github.com";
}

/** The accounts a lane started here runs as: those of CLAUDE_CONFIG_DIR and GH_CONFIG_DIR, as set here. */
async function readAccounts(git: Git, notes: string[]): Promise<Accounts> {
  const claudeDir = process.env["CLAUDE_CONFIG_DIR"] || null;
  const ghDir = process.env["GH_CONFIG_DIR"] || null;
  let c;
  try {
    c = await run("claude", ["auth", "status", "--json"], { cwd: git.cwd });
  } catch {
    throw new Failed("error", "claude is not on PATH: a lane runs Claude Code");
  }
  let said: Record<string, unknown> = {};
  try {
    said = JSON.parse(c.stdout) as Record<string, unknown>;
  } catch {
    said = {};
  }
  const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  const claude = { configDir: claudeDir, signedIn: c.code === 0 && said["loggedIn"] === true, account: str(said["email"]), org: str(said["orgName"]) };

  const host = originHost((await git.run(["remote", "get-url", "origin"])).stdout);
  let login: string | null = null;
  try {
    const g = await run("gh", ["auth", "status", "--active", "--json", "hosts"], { cwd: git.cwd });
    const hosts = (JSON.parse(g.stdout) as { hosts?: Record<string, Array<{ login?: unknown; active?: unknown }>> }).hosts ?? {};
    login = str((hosts[host] ?? hosts["github.com"] ?? []).find((a) => a.active === true)?.login);
  } catch {
    login = null;
  }
  if (!login) {
    notes.push(`no GitHub account is signed in to gh for ${host}${ghDir ? ` in GH_CONFIG_DIR=${ghDir}` : ""}: on GitHub, land asks gh for its token, so this lane could claim but not land`);
  }
  return { claude, github: { configDir: ghDir, account: login } };
}

function accountLines(a: Accounts): string[] {
  const c = a.claude;
  const g = a.github;
  return [
    `  Claude    ${c.signedIn ? `${c.account ?? "signed in"}${c.org ? ` (${c.org})` : ""}` : "not signed in"}, ${c.configDir ? `CLAUDE_CONFIG_DIR=${c.configDir}` : "the default folder (CLAUDE_CONFIG_DIR is not set)"}`,
    `  GitHub    ${g.account ?? "no account"}, ${g.configDir ? `GH_CONFIG_DIR=${g.configDir}` : "gh's default folder (GH_CONFIG_DIR is not set)"}`,
  ];
}

/** The claims this lane holds that keep its worktree: `held`, or `landing` while its pull request waits. */
async function claimsOf(version: string, worktree: string, laneId: string, dryRun: boolean): Promise<Claim[] | LanesReply> {
  if (dryRun) {
    // heartbeat may write a renewal, so a dry run reads status instead.
    const st = await lanesAt(version, worktree, ["status"]);
    if (st.code !== 0 || !st.json) return st;
    return (st.json as unknown as StatusOutput).claims.filter((c) => c.lane === laneId && (c.state === "held" || c.state === "landing"));
  }
  const hb = await lanesAt(version, worktree, ["heartbeat"]);
  if (hb.code === EXIT.ok && hb.json) return [(hb.json as unknown as HeartbeatOutput).claim];
  if (hb.code === EXIT.refused) return [];
  return hb;
}

function lanesFailed(verb: string, r: LanesReply): { code: number; message: string } {
  const message = typeof r.json?.["message"] === "string" ? r.json["message"] : firstLine(r.stderr) || "no message";
  const code = r.code === EXIT.refused || r.code === EXIT.unreachable ? r.code : EXIT.error;
  return { code, message: `lanes ${verb}: ${message}` };
}

/** The terminal kind, and whether `--terminal` or LANES_TERMINAL chose it rather than the default. */
function check(o: StartOptions): { kind: TerminalKind; chosen: boolean } {
  if (!NAME.test(o.lane)) throw new Failed("error", `"${o.lane}" cannot name a lane: use letters, digits, ".", "_" and "-", starting with a letter or digit`);
  if (o.loop && o.ticket !== null) throw new Failed("error", "usage: bmad-lanes start <lane> --loop takes no ticket: the loop takes tickets from lanes ready");
  if (o.loop && o.human) throw new Failed("error", "--loop runs unattended, so it takes no --human");
  if (!o.loop && o.ticket === null) throw new Failed("error", "usage: bmad-lanes start <lane> <ticket> [--auto | --human], or bmad-lanes start <lane> --loop");
  if (o.ticket !== null && !TICKET.test(o.ticket)) throw new Failed("error", `"${o.ticket}" is not a ticket's ref, such as 1.2`);
  const named = o.terminal ?? (process.env["LANES_TERMINAL"]?.trim() || undefined);
  const kind = named ?? "none";
  if (!isTerminalKind(kind)) throw new Failed("error", `unknown terminal "${kind}": expected one of ${TERMINALS.join(", ")}`);
  return { kind, chosen: named !== undefined };
}

/**
 * Said when `none` is only the default: in the field test, a person in Herdr pasted each printed
 * command into a new tab, not knowing that start could open it (ADR 0007, "The terminal").
 */
const NO_TERMINAL_CHOSEN =
  "no terminal was chosen, so start opened nothing. To have it open the session: --terminal herdr, tmux, iterm, terminal or bg, or set LANES_TERMINAL to one of them in your shell's profile";

export async function start(cwd: string, o: StartOptions): Promise<StartResult> {
  const r: StartResult = {
    ok: false,
    command: "start",
    dryRun: o.dryRun,
    lane: o.lane,
    ticket: o.ticket,
    loop: o.loop,
    mode: o.human ? "human" : "auto",
    version: null,
    worktree: null,
    accounts: null,
    port: null,
    claim: null,
    session: null,
    terminal: null,
    notes: [],
  };
  try {
    return await steps(cwd, o, r);
  } catch (e) {
    if (e instanceof Failed) throw new StartStopped(e.reason === "unreachable" ? EXIT.unreachable : EXIT.error, e.message, r);
    throw e;
  }
}

async function steps(cwd: string, o: StartOptions, r: StartResult): Promise<StartResult> {
  const { kind, chosen } = check(o);
  const what = o.loop ? "the dev agent's unattended loop" : `ticket ${o.ticket}`;
  o.say(`bmad-lanes start: lane ${o.lane}, ${what} (${r.mode})${o.dryRun ? "; dry run: nothing is made, claimed or opened" : ""}`);

  // The main checkout, found by reading files: no git runs before the checks. start runs nowhere
  // inside a lane, where the nearest git folder above could be a repository a lane's agent made,
  // whose config git would obey (security review of d5efcb0). The folder found is this one or
  // above it, so outside a lane whenever this one is.
  const insideLane = (p: string): boolean => `${real(p)}/`.includes(`/${WORKTREES}/`);
  const notInLane = `start runs in the main checkout, not inside a lane's worktree (${WORKTREES}/): cd to the main checkout and run it there`;
  if (insideLane(cwd)) throw new Failed("error", notInLane);
  const above = gitFolderAbove(cwd);
  if (!above) throw new Failed("error", `not inside a git checkout: ${cwd}`);
  checkMainGitDir(above);
  const records = await checkedRecords(above);
  const root = resolve(above, "..");
  const git = new Git(root);
  const fetched = await git.run(["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  if (fetched.code !== 0) throw new Failed("unreachable", `cannot fetch main from origin: ${firstLine(fetched.stderr)}`);
  const version = await pinnedOnMain(git);
  r.version = version;
  if (!atLeast(version, START_SINCE)) {
    throw new Failed(
      "error",
      `origin/main pins bmad-lanes ${version}, and a lane started here needs ${START_SINCE.join(".")} or later there, for its rules and its lanes: run npx bmad-lanes@${VERSION} update on a branch and land it, then start the lane`,
    );
  }
  o.say(`  lanes     bmad-lanes ${version}, as origin/main pins it`);

  const accounts = await readAccounts(git, r.notes);
  r.accounts = accounts;
  for (const line of accountLines(accounts)) o.say(line);
  if (!accounts.claude.signedIn) {
    const where = accounts.claude.configDir ? `CLAUDE_CONFIG_DIR=${accounts.claude.configDir}` : "the default Claude folder";
    throw new Failed("error", `Claude Code is not signed in for ${where}, so the lane's session could not build: sign in there with claude auth login, then start again. Nothing was claimed`);
  }

  const gitDir = await git.out(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (real(gitDir) !== real(above)) throw new Failed("error", `${root} is not a main checkout: its git folder is ${gitDir}. Run start in the main checkout`);
  const path = join(root, WORKTREES, o.lane);
  const exists = existsSync(path);
  if (exists && !records.has(real(join(path, ".git")))) {
    throw new Failed("error", `${path} is not a worktree the main checkout records: remove the folder, or make the lane with bmad-lanes lane, then start again`);
  }
  r.worktree = { path, made: false };
  if (!exists && !o.dryRun) {
    const made = await newLane(root, o.lane, { initiative: o.initiative });
    r.worktree = { path: made.path, made: true };
    r.notes.push(...made.notes);
    o.say(`  worktree  ${made.path}, made at origin/main ${made.main.slice(0, 12)}`);
  } else {
    o.say(`  worktree  ${path}${exists ? "" : ", which would be made at a fresh origin/main"}`);
  }
  const laneId = laneIdFor(path);

  if (exists) {
    const held = await claimsOf(version, path, laneId, o.dryRun);
    if (!Array.isArray(held)) {
      const f = lanesFailed(o.dryRun ? "status" : "heartbeat", held);
      if (held.json) r.lanes = held.json;
      throw new StartStopped(f.code, f.message, r);
    }
    const other = held.find((c) => o.loop || c.ticket !== o.ticket || (o.initiative !== undefined && c.initiative !== o.initiative));
    if (other) {
      const why = o.loop ? "the loop claims each ticket itself, so it starts in a lane that holds none" : "a lane builds one ticket at a time";
      throw new StartStopped(
        EXIT.refused,
        `lane ${o.lane} holds ${other.initiative} ${other.ticket} (${other.state}), and ${why}: start another lane, or ${other.state === "landing" ? "wait until its pull request is merged or closed" : "finish or release that ticket"} first`,
        r,
      );
    }
  }

  let port: number;
  if (o.loop || o.dryRun) {
    port = portFor(laneId, new Set());
    if (o.dryRun && !o.loop) r.notes.push(`LANES_PORT ${port} is derived from the lane id; the claim moves it on if a live lane already uses it`);
  } else {
    const args = ["claim", o.ticket ?? "", ...(o.human ? ["--human"] : []), ...(o.initiative ? ["--initiative", o.initiative] : [])];
    const c = await lanesAt(version, path, args);
    if (c.code !== EXIT.ok || !c.json) {
      const f = lanesFailed("claim", c);
      if (c.json) r.lanes = c.json;
      throw new StartStopped(f.code, `${f.message}. Nothing was opened`, r);
    }
    const out = c.json as unknown as ClaimOutput;
    r.claim = out.claim;
    port = out.lane.port;
    const until = out.claim.expires ? ` until ${out.claim.expires}` : "";
    const over = out.takeover ? `, taken over from ${out.takeover.from}` : "";
    o.say(`  claim     ${out.claim.initiative} ${out.claim.ticket} ${out.claim.state}${until}${over}, branch ${out.claim.branch}, port ${port}`);
  }
  r.port = port;

  const name = o.loop ? `${o.lane} · loop` : `${o.lane} · ticket ${o.ticket}`;
  // Again, as a lane made just now has a record of its own. The policy names every record folder,
  // stale or not: a dry run or --loop prunes none.
  const recorded = await checkedRecords(gitDir);
  const own = recorded.get(real(join(r.worktree.path, ".git"))) ?? join(gitDir, "worktrees", o.lane);
  const laneGitDirs = [...(await recordFolders(gitDir)), own];
  const laneCache = laneCacheOf(r.worktree.path);
  const envFile = o.dryRun ? join(laneCache, "env.sh") : await writeLaneCache(laneCache, r.worktree.path);
  const policy = lanePolicy({ laneCache, envFile, gitDir, worktree: r.worktree.path, laneGitDirs });
  const vars = [
    ...(process.env["CLAUDE_CONFIG_DIR"] ? [`CLAUDE_CONFIG_DIR=${process.env["CLAUDE_CONFIG_DIR"]}`] : []),
    ...(process.env["GH_CONFIG_DIR"] ? [`GH_CONFIG_DIR=${process.env["GH_CONFIG_DIR"]}`] : []),
    `CLAUDE_ENV_FILE=${envFile}`,
    `LANES_PORT=${port}`,
  ];
  const prompt = o.loop ? "/bmad-agent-dev UNATTENDED" : o.human ? `/bmad-build ticket ${o.ticket}` : `/bmad-build-auto ticket ${o.ticket}`;
  const argv = [
    "env",
    ...vars,
    "claude",
    ...(kind === "bg" ? ["--bg"] : []),
    "-n",
    name,
    ...(o.human ? [] : ["--permission-mode", "auto"]),
    "--settings",
    JSON.stringify(policy),
    prompt,
  ];
  const session: Session = { name, short: o.loop ? name : `${o.lane} · ${o.ticket}`, worktree: r.worktree.path, argv };
  r.session = { name, argv, line: shellLine(argv) };
  if (kind === "none" && !chosen) r.notes.push(NO_TERMINAL_CHOSEN);

  if (o.dryRun) {
    r.terminal = { kind, opened: false, detail: "dry run: nothing was opened" };
    o.say(`  would open ${kind === "none" ? "nothing; it prints the command" : kind}: ${byHand(session)}`);
    r.ok = true;
    return r;
  }
  const opened = await openTerminal(kind, session);
  r.terminal = opened;
  if (kind !== "none" && !opened.opened) {
    o.say(`  run it yourself: ${byHand(session)}`);
    throw new StartStopped(EXIT.error, `could not open the ${kind} terminal (${opened.detail}). ${r.claim ? "The claim stays held and lapses like any other; " : ""}run the session yourself with the command above`, r);
  }
  o.say(`  session   ${opened.detail}`);
  r.ok = true;
  return r;
}
