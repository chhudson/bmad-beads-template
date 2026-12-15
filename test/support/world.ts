/**
 * A test world: one shared remote, the owner's checkout with BMAD 7 and the shop plan, and as
 * many lanes, other machines and CI runners as a test asks for. Everything is local and
 * throwaway: the remote is a bare repository, which enforces `--force-with-lease` the way
 * GitHub did in spike 1, and nothing reaches a forge (LANES_HOST=none).
 *
 * Git runs with its own config (no system or user config, no signing, no hooks, no automatic
 * gc, which a push can start in the background), so the developer's setup cannot change a result. Set LANES_TEST_KEEP=1 to keep a world for a look
 * after the test.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import type { ClaimOutput } from "../../src/contract.ts";
import { APP_FILES, INITIATIVE, PERSONAL_CONFIG, PERSONAL_CONFIG_BODY, PLAN_FILES } from "./fixture.ts";
import { expectOk, lanes, lanesCommand, type LanesResult } from "./lanes.ts";
import { BMAD_PROJECT, BMAD_PROJECT_READY, TICKETS_PY } from "./paths.ts";
import { check, run, type RunResult } from "./proc.ts";

const GITCONFIG = `[user]
\tname = Lanes Test
\temail = lanes-test@example.invalid
[init]
\tdefaultBranch = main
[commit]
\tgpgsign = false
[tag]
\tgpgsign = false
[advice]
\tdetachedHead = false
[merge]
\tconflictStyle = merge
[gc]
\tauto = 0
[receive]
\tautogc = false
[maintenance]
\tauto = false
`;

const AGENT_SCRIPT = fileURLToPath(new URL("./agent.ts", import.meta.url));

function isolatedEnv(root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Nothing of the developer's git, lanes or GitHub setup leaks in: no test may reach GitHub.
    if (!/^(GIT_|LANES_|GH_|GITHUB_)/.test(k)) env[k] = v;
  }
  env["GIT_CONFIG_NOSYSTEM"] = "1";
  env["GIT_CONFIG_GLOBAL"] = join(root, "gitconfig");
  env["GIT_TERMINAL_PROMPT"] = "0";
  env["LANES_HOST"] = "none";
  return env;
}

interface TicketRow {
  ref: string | number;
}

function refs(rows: unknown): string[] {
  return ((rows as TicketRow[] | undefined) ?? []).map((r) => String(r.ref)).sort();
}

/** What BMAD's own `tickets.py next` says, as ticket refs. */
export interface Readiness {
  folder: string;
  ready: string[];
  blocked: string[];
  inProgress: string[];
}

export class Checkout {
  readonly world: World;
  readonly name: string;
  readonly dir: string;

  constructor(world: World, name: string, dir: string) {
    this.world = world;
    this.name = name;
    this.dir = dir;
  }

  git(...args: string[]): Promise<string> {
    return check("git", args, { cwd: this.dir, env: this.world.env });
  }

  gitRun(...args: string[]): Promise<RunResult> {
    return run("git", args, { cwd: this.dir, env: this.world.env });
  }

  async head(): Promise<string> {
    return (await this.git("rev-parse", "HEAD")).trim();
  }

  /** The checked-out branch, or null on a detached HEAD. */
  async branch(): Promise<string | null> {
    const r = await this.gitRun("symbolic-ref", "--short", "-q", "HEAD");
    return r.code === 0 ? r.stdout.trim() : null;
  }

  async write(rel: string, content: string): Promise<void> {
    const path = join(this.dir, rel);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }

  read(rel: string): Promise<string> {
    return readFile(join(this.dir, rel), "utf8");
  }

  async commitAll(message: string): Promise<string> {
    await this.git("add", "-A");
    await this.git("-c", `user.name=${this.name}`, "-c", `user.email=${this.name}@example.invalid`, "commit", "-q", "-m", message);
    return this.head();
  }

  /** BMAD's tickets.py in this checkout. Callers name the initiative, as CI must. */
  async tickets(...args: string[]): Promise<Record<string, unknown>> {
    const out = await check("uv", ["run", "--quiet", TICKETS_PY, "--project-root", this.dir, ...args], {
      cwd: this.dir,
      env: this.world.env,
    });
    return JSON.parse(out) as Record<string, unknown>;
  }

  /** Writes a story's status the way BMAD's builds do: into its plan file, with `tickets.py mark`. */
  async mark(ticket: string, status: string): Promise<void> {
    await this.tickets("mark", INITIATIVE, ticket, status);
  }

  /** Builds a story as a lane does: in-progress, then the code change and built, each committed. */
  async build(ticket: string, edits: Record<string, string> = {}): Promise<string> {
    await this.mark(ticket, "in-progress");
    await this.commitAll(`${ticket}: in-progress`);
    for (const [rel, content] of Object.entries(edits)) await this.write(rel, content);
    await this.mark(ticket, "built");
    return this.commitAll(`${ticket}: built`);
  }

  /** Pushes the checked-out branch to the same name on the shared remote. */
  async push(): Promise<void> {
    await this.git("push", "-q", "origin", "HEAD");
  }

  lanes(...args: string[]): Promise<LanesResult> {
    return lanes(this.dir, this.world.env, args);
  }

  /** An agent session in this lane: it claims `ticket`, then renews every `everyMs` until killed. */
  startAgent(ticket: string, ttlSeconds: number, everyMs: number): Promise<Agent> {
    return Agent.start(this, ticket, ttlSeconds, everyMs);
  }
}

interface AgentLine {
  event: "claim" | "renew" | "renew-failed";
  result: LanesResult;
}

/**
 * A stand-in for an agent session with the lanes plugin: a separate process that claims a ticket
 * and renews the claim on a timer, as the plugin's hook does. Killing it with SIGKILL is the
 * "agent killed mid-claim" of #87's scenario: no release, no goodbye.
 */
export class Agent {
  readonly lane: Checkout;
  readonly child: ChildProcess;
  readonly claim: ClaimOutput;
  readonly renewals: LanesResult[] = [];
  readonly failures: LanesResult[] = [];
  private readonly exited: Promise<void>;

  private constructor(lane: Checkout, child: ChildProcess, exited: Promise<void>, claim: ClaimOutput, lines: AsyncIterator<string>) {
    this.lane = lane;
    this.child = child;
    this.claim = claim;
    this.exited = exited;
    void (async () => {
      for (;;) {
        const next = await lines.next();
        if (next.done) return;
        const line = JSON.parse(next.value) as AgentLine;
        (line.event === "renew" ? this.renewals : this.failures).push(line.result);
      }
    })();
  }

  static async start(lane: Checkout, ticket: string, ttlSeconds: number, everyMs: number): Promise<Agent> {
    const child = spawn(process.execPath, [AGENT_SCRIPT, ticket, String(ttlSeconds), String(everyMs)], {
      cwd: lane.dir,
      env: { ...lane.world.env, LANES_CMD: JSON.stringify(lanesCommand()) },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
    if (!child.stdout) throw new Error("agent has no stdout");
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const first = await lines.next();
    if (first.done) throw new Error(`agent in ${lane.name} exited before claiming`);
    const line = JSON.parse(first.value) as AgentLine;
    const claim = expectOk(line.result, "claim");
    return new Agent(lane, child, exited, claim, lines);
  }

  /** SIGKILL: the process gets no chance to release its claim. */
  async kill(): Promise<void> {
    this.child.kill("SIGKILL");
    await this.exited;
  }
}

export class World {
  readonly root: string;
  readonly origin: string;
  readonly env: NodeJS.ProcessEnv;
  private ownerCheckout: Checkout | undefined;
  private probeCheckout: Checkout | undefined;
  private runners = 0;

  private constructor(root: string) {
    this.root = root;
    this.origin = join(root, "origin.git");
    this.env = isolatedEnv(root);
  }

  static async create(): Promise<World> {
    if (!existsSync(BMAD_PROJECT_READY)) {
      throw new Error('no BMAD test project yet: run "npm test", whose pretest step builds it');
    }
    const world = new World(await mkdtemp(join(tmpdir(), "lanes-world-")));
    await world.init();
    return world;
  }

  /** The owner's main checkout: where BMAD's personal config lives, and where merges happen. */
  get owner(): Checkout {
    if (!this.ownerCheckout) throw new Error("world not initialised");
    return this.ownerCheckout;
  }

  private async init(): Promise<void> {
    await writeFile(join(this.root, "gitconfig"), GITCONFIG);
    await check("git", ["init", "-q", "--bare", "-b", "main", this.origin], { cwd: this.root, env: this.env });
    const dir = join(this.root, "owner");
    await cp(BMAD_PROJECT, dir, { recursive: true });
    const owner = new Checkout(this, "owner", dir);
    await owner.git("init", "-q", "-b", "main");
    for (const [rel, body] of Object.entries({ ...PLAN_FILES, ...APP_FILES })) await owner.write(rel, body);
    await owner.commitAll("Seed: a BMAD 7 project with the shop initiative");
    await owner.git("remote", "add", "origin", this.origin);
    await owner.git("push", "-q", "-u", "origin", "main");
    await this.personalConfig(owner);
    this.ownerCheckout = owner;
  }

  private async personalConfig(c: Checkout): Promise<void> {
    await c.write(PERSONAL_CONFIG, PERSONAL_CONFIG_BODY);
    const r = await c.gitRun("check-ignore", "-q", PERSONAL_CONFIG);
    if (r.code !== 0) throw new Error(`${PERSONAL_CONFIG} is not gitignored in ${c.name}: BMAD's setup has changed`);
  }

  /** A lane on the owner's machine: a linked worktree of the owner's checkout, detached at origin/main. */
  async lane(name: string): Promise<Checkout> {
    const dir = join(this.root, "lanes", name);
    await this.owner.git("fetch", "-q", "origin");
    await this.owner.git("worktree", "add", "-q", "--detach", dir, "origin/main");
    return new Checkout(this, name, dir);
  }

  /** Another machine: its own clone of the shared remote, with its own personal config. */
  async machine(name: string): Promise<Checkout> {
    const dir = join(this.root, name);
    await check("git", ["clone", "-q", this.origin, dir], { cwd: this.root, env: this.env });
    const c = new Checkout(this, name, dir);
    await this.personalConfig(c);
    return c;
  }

  /** A CI runner: a fresh clone with no personal config, as on GitHub Actions. */
  async ci(): Promise<Checkout> {
    const name = `ci-${++this.runners}`;
    const dir = join(this.root, name);
    await check("git", ["clone", "-q", this.origin, dir], { cwd: this.root, env: this.env });
    return new Checkout(this, name, dir);
  }

  /** The ticket gate on `branch`'s pull request, run the way CI runs it. */
  async gate(branch: string): Promise<LanesResult> {
    return (await this.ci()).lanes("gate", "--branch", branch);
  }

  /**
   * The owner merges `branch`'s pull request. As on GitHub with the gate a required check, the
   * merge is refused unless the gate passes. Returns main's new head.
   */
  async merge(branch: string): Promise<string> {
    expectOk(await this.gate(branch), "gate");
    return this.squash(branch);
  }

  /** The squash merge itself, with no gate. Only the harness's own checks call this directly. */
  async squash(branch: string): Promise<string> {
    const o = await this.ownerOnMain();
    await o.git("merge", "-q", "--squash", `origin/${branch}`);
    await o.git("-c", "user.name=owner", "-c", "user.email=owner@example.invalid", "commit", "-q", "-m", `Land ${branch} (squash)`);
    await o.git("push", "-q", "--no-verify", "origin", "main"); // GitHub's merge runs no local hook
    return o.head();
  }

  /** The owner reverts a commit on main: a revert pull request, which carries no ticket. */
  async revert(sha: string): Promise<string> {
    const o = await this.ownerOnMain();
    await o.git("-c", "user.name=owner", "-c", "user.email=owner@example.invalid", "revert", "--no-edit", sha);
    await o.git("push", "-q", "--no-verify", "origin", "main"); // GitHub's merge runs no local hook
    return o.head();
  }

  private async ownerOnMain(): Promise<Checkout> {
    const o = this.owner;
    await o.git("fetch", "-q", "origin");
    await o.git("checkout", "-q", "main");
    await o.git("reset", "-q", "--hard", "origin/main");
    return o;
  }

  /** BMAD's own readiness on a freshly fetched origin/main, read from a linked worktree (spike 2). */
  async bmadReadiness(): Promise<Readiness> {
    const probe = await this.probe();
    const d = await probe.tickets("next", INITIATIVE);
    return {
      folder: String(d["folder"]),
      ready: refs(d["ready_to_start"]),
      blocked: refs(d["blocked"]),
      inProgress: refs(d["in_progress"]),
    };
  }

  private async probe(): Promise<Checkout> {
    if (!this.probeCheckout) {
      const dir = join(this.root, "probe");
      await this.owner.git("fetch", "-q", "origin");
      await this.owner.git("worktree", "add", "-q", "--detach", dir, "origin/main");
      this.probeCheckout = new Checkout(this, "probe", dir);
    } else {
      await this.probeCheckout.git("fetch", "-q", "origin");
      await this.probeCheckout.git("checkout", "-q", "--detach", "origin/main");
    }
    return this.probeCheckout;
  }

  /** The claim refs on the shared remote, read with plain git: ref name to commit. */
  async remoteClaims(): Promise<Map<string, string>> {
    const out = await this.owner.git("ls-remote", "origin", "refs/claims/*");
    const claims = new Map<string, string>();
    for (const line of out.split("\n")) {
      const [sha, ref] = line.split("\t");
      if (sha && ref) claims.set(ref, sha);
    }
    return claims;
  }

  async dispose(): Promise<void> {
    if (process.env["LANES_TEST_KEEP"]) {
      console.log(`kept test world: ${this.root}`);
      return;
    }
    await rm(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** Starts every run in the same tick and waits for all of them, as spike 1's race did. */
export function race<T>(runs: Array<() => Promise<T>>): Promise<T[]> {
  return Promise.all(runs.map((f) => f()));
}
