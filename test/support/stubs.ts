/**
 * Stand-ins for the programs `bmad-lanes start` runs, put first on PATH so that no test opens a
 * real session or terminal (ADR 0007, "Tests"). Each stub appends one JSON line per call to a
 * shared log, in order: the tool, its arguments, its folder and its environment. What a stub
 * prints and how it exits comes from a behaviour file the test can change between runs.
 *
 *   claude     `auth status --json` answers for the CLAUDE_CONFIG_DIR it sees; `--bg` prints an id;
 *              anything else is a session, recorded and ended
 *   gh         `auth status --json hosts` answers for the GH_CONFIG_DIR it sees
 *   npx        records the package it was asked for, then runs the lanes under test, given as
 *              `-- lanes <args>` or `-- sh -c <script> sh <folder> <args>` with `lanes` on PATH
 *   herdr-app, tmux, osascript
 *              recorded; print to stderr and exit as the behaviour file says (tmux: per subcommand)
 */

import { readFileSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lanesCommand } from "./lanes.ts";

export const STUBBED = ["claude", "gh", "npx", "herdr-app", "tmux", "osascript"] as const;
export type Stubbed = (typeof STUBBED)[number];

export interface StubCall {
  tool: Stubbed;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface ClaudeAccount {
  loggedIn: boolean;
  email?: string;
  orgName?: string;
}

export interface Behaviour {
  /** Keyed by CLAUDE_CONFIG_DIR, or "" when it is unset. A folder not listed is signed out. */
  claude: Record<string, ClaudeAccount>;
  /** Keyed by GH_CONFIG_DIR, or "" when it is unset: the active login on github.com, or null. */
  gh: Record<string, string | null>;
  /** Exit codes, by tool; tmux by subcommand, such as `has-session`. Default 0. */
  exit: Partial<Record<Exclude<Stubbed, "tmux">, number>> & { tmux?: Record<string, number> };
  /** What a tool prints to stderr before it exits, by tool, such as the error macOS gives osascript. */
  stderr: Partial<Record<Stubbed, string>>;
  /** The lanes command the npx stub runs, as `lanesCommand()` gives it. */
  lanes: string[];
}

/** One script serves every stub: it knows which one it is from the name it was run as. */
const SCRIPT = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
const here = dirname(process.argv[1]);
const tool = basename(process.argv[1]);
const argv = process.argv.slice(2);
const b = JSON.parse(readFileSync(join(here, "..", "behaviour.json"), "utf8"));
appendFileSync(join(here, "..", "calls.jsonl"), JSON.stringify({ tool, argv, cwd: process.cwd(), env: process.env }) + "\n");
const exitOf = (fallback = 0) => {
  const e = b.exit[tool];
  if (typeof e === "number") return e;
  if (e && typeof e === "object") return e[argv[0]] ?? fallback;
  return fallback;
};
if (tool === "claude" && argv[0] === "auth" && argv[1] === "status") {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? "";
  const a = b.claude[dir] ?? { loggedIn: false };
  const out = { loggedIn: a.loggedIn, authMethod: a.loggedIn ? "claude.ai" : "none", configDirectory: dir || "(default)" };
  if (a.loggedIn) Object.assign(out, { email: a.email ?? null, orgName: a.orgName ?? null });
  process.stdout.write(JSON.stringify(out) + "\n");
  process.exit(a.loggedIn ? 0 : 1);
}
if (tool === "claude" && argv.includes("--bg")) {
  process.stdout.write("Started background session lanes-stub-1\n");
  process.exit(exitOf());
}
if (tool === "gh" && argv[0] === "auth" && argv[1] === "status") {
  const login = b.gh[process.env.GH_CONFIG_DIR ?? ""] ?? null;
  const hosts = login ? { "github.com": [{ host: "github.com", login, active: true, state: "success" }] } : {};
  process.stdout.write(JSON.stringify({ hosts }) + "\n");
  process.exit(0);
}
if (tool === "npx") {
  const dash = argv.indexOf("--");
  const rest = argv.slice(dash + 1);
  if (rest[0] === "sh") {
    const r = spawnSync("sh", rest.slice(1), { stdio: "inherit", env: { ...process.env, PATH: join(here, "..", "lanes-bin") + ":" + process.env.PATH } });
    process.exit(r.status ?? 1);
  }
  if (rest[0] !== "lanes") { process.stderr.write("npx stub: expected -- lanes or -- sh\n"); process.exit(1); }
  const [cmd, ...pre] = b.lanes;
  const r = spawnSync(cmd, [...pre, ...rest.slice(1)], { stdio: "inherit", env: process.env });
  process.exit(r.status ?? 1);
}
if (b.stderr[tool]) process.stderr.write(b.stderr[tool]);
process.exit(exitOf());
`;

export class Stubs {
  readonly dir: string;
  readonly bin: string;
  private readonly behaviourFile: string;
  private readonly logFile: string;
  behaviour: Behaviour;

  private constructor(dir: string) {
    this.dir = dir;
    this.bin = join(dir, "bin");
    this.behaviourFile = join(dir, "behaviour.json");
    this.logFile = join(dir, "calls.jsonl");
    this.behaviour = { claude: { "": { loggedIn: true, email: "lane-tester@example.invalid" } }, gh: { "": "lane-tester" }, exit: {}, stderr: {}, lanes: lanesCommand() };
  }

  static async create(dir: string): Promise<Stubs> {
    const s = new Stubs(dir);
    await mkdir(s.bin, { recursive: true });
    const script = join(dir, "stub.mjs");
    await writeFile(script, SCRIPT);
    for (const tool of STUBBED) {
      const path = join(s.bin, tool);
      // An extensionless file is CommonJS to Node, so the stub imports the ES module that does the work.
      await writeFile(path, `#!${process.execPath}\nimport(${JSON.stringify(script)});\n`);
      await chmod(path, 0o755);
    }
    // What the npx stub puts on PATH as `lanes`: the lanes under test.
    await mkdir(join(dir, "lanes-bin"));
    const shim = join(dir, "lanes-bin", "lanes");
    await writeFile(shim, `#!${process.execPath}\nconst { spawnSync } = require("node:child_process");\nconst [cmd, ...pre] = ${JSON.stringify(s.behaviour.lanes)};\nprocess.exit(spawnSync(cmd, [...pre, ...process.argv.slice(2)], { stdio: "inherit" }).status ?? 1);\n`);
    await chmod(shim, 0o755);
    await writeFile(s.logFile, "");
    await s.save();
    return s;
  }

  /** Writes the behaviour file; call after changing `behaviour`. */
  async save(): Promise<void> {
    await writeFile(this.behaviourFile, JSON.stringify(this.behaviour));
  }

  /** `base` with the stubs first on PATH. */
  env(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return { ...base, PATH: `${this.bin}:${base["PATH"] ?? ""}` };
  }

  /** Every call so far, in order, or those of one tool. */
  calls(tool?: Stubbed): StubCall[] {
    const all = readFileSync(this.logFile, "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as StubCall);
    return tool ? all.filter((c) => c.tool === tool) : all;
  }

  /** Forgets the calls so far. */
  async reset(): Promise<void> {
    await writeFile(this.logFile, "");
  }

  async raw(): Promise<string> {
    return readFile(this.logFile, "utf8");
  }
}

/** The `lanes` verb an npx call ran: the word after `-- lanes`, or after the folder `sh -c` changes into. */
export function lanesVerb(c: StubCall): string | undefined {
  const dash = c.argv.indexOf("--");
  if (dash < 0) return undefined;
  if (c.argv[dash + 1] === "lanes") return c.argv[dash + 2];
  return c.argv[dash + 1] === "sh" ? c.argv[dash + 6] : undefined;
}

/** The folder an npx call ran lanes in: the one `sh -c 'cd "$1" ...'` changes into, else npx's own. */
export function lanesFolder(c: StubCall): string {
  const dash = c.argv.indexOf("--");
  return c.argv[dash + 1] === "sh" && /^cd "\$1"/.test(c.argv[dash + 3] ?? "") ? (c.argv[dash + 5] ?? "") : c.cwd;
}
