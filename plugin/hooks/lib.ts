/**
 * What the lanes plugin's hooks share: read the hook's input, find the worktree, and run the
 * project's own `lanes` command. A hook must never get in a session's way, so every failure here
 * ends in "nothing to say", never in an error.
 *
 * A hook never runs a file from the checkout. A plugin hook runs in every session, in any
 * repository, so a repository carrying its own `.lanes/lanes` would choose what runs. The hook reads
 * the pinned version from `.lanes/installed.json`, as data, and runs that release of bmad-lanes
 * through npx from a folder outside the checkout, where a planted `.npmrc` cannot pick npm's
 * registry either; then it changes into the worktree. LANES_CMD, a path or a JSON array the user
 * sets, replaces all that, as it does for the acceptance suite.
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface HookInput {
  cwd?: string;
  hook_event_name?: string;
  source?: string;
}

export async function readInput(): Promise<HookInput> {
  let raw = "";
  for await (const chunk of process.stdin) raw += String(chunk);
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as HookInput) : {};
  } catch {
    return {};
  }
}

interface Ran {
  code: number | null;
  stdout: string;
}

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    let stdout = "";
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "ignore"], timeout: timeoutMs });
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      stdout += d;
    });
    child.on("error", () => resolve({ code: null, stdout: "" }));
    child.on("close", (code) => resolve({ code, stdout }));
  });
}

export interface Worktree {
  top: string;
  /** This worktree's own git folder: per lane, unlike the clone's common one. */
  gitDir: string;
  /** A linked worktree, as lanes are; false for a clone's main checkout. */
  linked: boolean;
}

/** The worktree at `cwd`, when it is a bmad-lanes project: one whose top has `.lanes/installed.json`. */
export async function lanesWorktree(cwd: string): Promise<Worktree | undefined> {
  const r = await run("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"], cwd, 5000);
  const [top, gitDir, common] = r.stdout.trim().split("\n");
  if (r.code !== 0 || !top || !gitDir || !common) return undefined;
  if (!existsSync(join(top, ".lanes", "installed.json")) && !process.env["LANES_CMD"]) return undefined;
  return { top, gitDir, linked: gitDir !== common };
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** The bmad-lanes version the project pins, read as data; undefined unless it is a plain semver. */
function pinnedVersion(top: string): string | undefined {
  try {
    const v = (JSON.parse(readFileSync(join(top, ".lanes", "installed.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && VERSION.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** How to run lanes for the worktree at `top`: a command and the folder to run it from. */
function lanesCommand(top: string): { cmd: string[]; cwd: string } | undefined {
  const raw = process.env["LANES_CMD"]?.trim();
  if (raw) {
    if (!raw.startsWith("[")) return { cmd: [raw], cwd: top };
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((x) => typeof x === "string")) return { cmd: parsed, cwd: top };
    } catch {
      return undefined;
    }
    return undefined;
  }
  const version = pinnedVersion(top);
  if (!version) return undefined;
  return {
    cmd: ["npx", "--yes", `--package=bmad-lanes@${version}`, "--", "sh", "-c", 'cd "$1" && shift && exec lanes "$@"', "sh", top],
    cwd: tmpdir(),
  };
}

export interface LanesReply {
  code: number | null;
  json: Record<string, unknown> | undefined;
}

/** Runs `lanes <args>` in the worktree. A reply that is not one JSON object comes back as `json: undefined`. */
export async function lanes(top: string, args: string[], timeoutMs: number): Promise<LanesReply> {
  const how = lanesCommand(top);
  if (!how) return { code: null, json: undefined };
  const [cmd, ...pre] = how.cmd as [string, ...string[]];
  const r = await run(cmd, [...pre, ...args], how.cwd, timeoutMs);
  try {
    const parsed: unknown = JSON.parse(r.stdout.trim());
    return { code: r.code, json: typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined };
  } catch {
    return { code: r.code, json: undefined };
  }
}

/** The claim in a heartbeat reply, as the contract shapes it. */
export interface ClaimView {
  initiative: string;
  ticket: string;
  lane: string;
  state: string;
  expires: string | null;
  branch: string;
  human: boolean;
}

export function claimOf(reply: LanesReply): ClaimView | undefined {
  const c = reply.json?.["claim"];
  return typeof c === "object" && c !== null ? (c as ClaimView) : undefined;
}

/** The file whose time says when this lane's claim was last renewed by a hook. */
export function renewedMark(wt: Worktree): string {
  return join(wt.gitDir, "bmad-lanes-renewed");
}
