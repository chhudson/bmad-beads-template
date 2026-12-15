/**
 * BMAD's own readiness, through its own `tickets.py`, which lanes calls and never copies
 * (ADR 0001). Its JSON is checked against the shapes below at the boundary, so a change in a new
 * BMAD release fails loudly instead of being misread.
 *
 * Readiness is read from a snapshot of a commit (origin/main, or a pull request's base and
 * head): the BMAD install and the plan folder as that commit has them, extracted once per
 * commit under the clone's git directory. The initiative is always named explicitly, so the
 * snapshot needs no personal config, which is what made spike 2 prefer a linked worktree.
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Failed } from "./errors.ts";
import type { Lane } from "./lane.ts";
import { firstLine, run } from "./proc.ts";

const TICKETS_PY = join("_bmad", "method", "scripts", "tickets.py");

/** The statuses at which a ticket's work is on the branch it was read from. */
export const LANDED_STATUSES: ReadonlySet<string> = new Set(["built", "done"]);

export interface Row {
  ref: string;
  epic: string;
  title: string;
  status: string;
  hitl: boolean;
  plan_checkpoint: boolean;
  done_checkpoint: boolean;
}

export interface Next {
  folder: string;
  ready: Row[];
  inProgress: Row[];
  blocked: Row[];
  refine: Row[];
}

export interface Status {
  folder: string;
  tickets: Row[];
}

function changed(path: string, want: string, got: unknown): never {
  throw new Failed("error", `tickets.py output has changed: ${path} should be ${want}, got ${JSON.stringify(got)}`);
}

function obj(x: unknown, path: string): Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) changed(path, "an object", x);
  return x as Record<string, unknown>;
}

function text(x: unknown, path: string): string {
  if (typeof x !== "string") changed(path, "a string", x);
  return x;
}

function flag(x: unknown, path: string): boolean {
  if (x === undefined) return false;
  if (typeof x !== "boolean") changed(path, "a boolean", x);
  return x;
}

function row(x: unknown, path: string): Row {
  const o = obj(x, path);
  const ref = o["ref"];
  if (typeof ref !== "string" && typeof ref !== "number") changed(`${path}.ref`, "a string", ref);
  return {
    ref: String(ref),
    epic: text(o["epic"], `${path}.epic`),
    title: text(o["title"], `${path}.title`),
    status: text(o["status"], `${path}.status`),
    hitl: flag(o["hitl"], `${path}.hitl`),
    plan_checkpoint: flag(o["plan_checkpoint"], `${path}.plan_checkpoint`),
    done_checkpoint: flag(o["done_checkpoint"], `${path}.done_checkpoint`),
  };
}

function rows(x: unknown, path: string): Row[] {
  if (!Array.isArray(x)) changed(path, "an array", x);
  return x.map((y, i) => row(y, `${path}[${i}]`));
}

async function tickets(root: string, args: string[]): Promise<Record<string, unknown>> {
  const script = join(root, TICKETS_PY);
  if (!existsSync(script)) throw new Failed("error", `BMAD 7 is not installed in ${root}: no ${TICKETS_PY}`);
  const r = await run("uv", ["run", "--quiet", script, "--project-root", root, ...args], { cwd: root });
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    parsed = undefined;
  }
  if (r.code !== 0 || typeof parsed !== "object" || parsed === null) {
    const said = (parsed as { error?: unknown } | undefined)?.error;
    const why = typeof said === "string" ? said : firstLine(r.stderr) || firstLine(r.stdout);
    throw new Failed("error", `tickets.py ${args.join(" ")} exited ${r.code}: ${why}`);
  }
  return parsed as Record<string, unknown>;
}

/** `tickets.py next` on a project root, for one initiative. */
export async function next(root: string, initiative: string): Promise<Next> {
  const d = await tickets(root, ["next", initiative]);
  return {
    folder: text(d["folder"], "next.folder"),
    ready: rows(d["ready_to_start"], "next.ready_to_start"),
    inProgress: rows(d["in_progress"], "next.in_progress"),
    blocked: rows(d["blocked"], "next.blocked"),
    refine: rows(d["ready_to_refine"] ?? [], "next.ready_to_refine"),
  };
}

/** `tickets.py status` on a project root, for one initiative. */
export async function status(root: string, initiative: string): Promise<Status> {
  const d = await tickets(root, ["status", initiative]);
  return { folder: text(d["folder"], "status.folder"), tickets: rows(d["tickets"], "status.tickets") };
}

/**
 * The initiative a command works in: the one given, else BMAD's active initiative as the lane's
 * own checkout resolves it. A linked worktree reads the main checkout's personal config. CI has
 * none, so CI names the initiative.
 */
export async function resolveInitiative(lane: Lane, given: string | undefined): Promise<string> {
  if (given) return given;
  try {
    return text((await tickets(lane.top, ["next"]))["folder"], "next.folder");
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Failed("error", `no active initiative here; set BMAD's active initiative or pass --initiative (${why})`);
  }
}

/** The plan's output folder at a commit, relative to the project root (BMAD's `core.output_folder`). */
export async function outputFolder(lane: Lane, sha: string): Promise<string> {
  let folder = "_bmad-output";
  for (const file of ["_bmad/config.toml", "_bmad/custom/config.toml"]) {
    const r = await lane.git.run(["show", `${sha}:${file}`]);
    const m = r.code === 0 ? /^\s*output_folder\s*=\s*"([^"]*)"/m.exec(r.stdout) : null;
    if (m?.[1]) folder = m[1].replace(/^\{project-root\}\/?/, "");
  }
  return folder;
}

const KEEP_TREES = 32;

/** A snapshot of the BMAD install and the plan at `sha`, made once and then reused. */
export async function treeAt(lane: Lane, sha: string): Promise<string> {
  const base = join(lane.commonDir, "lanes", "trees");
  const dir = join(base, sha);
  if (existsSync(dir)) return dir;

  const wanted = ["_bmad", await outputFolder(lane, sha)];
  const present = (await lane.git.out(["ls-tree", "--name-only", sha, "--", ...wanted])).split("\n").filter(Boolean);
  if (!present.includes("_bmad")) throw new Failed("error", `BMAD is not installed at ${sha.slice(0, 12)}: no _bmad/`);

  await mkdir(base, { recursive: true });
  const tmp = await mkdtemp(join(base, ".tmp-"));
  try {
    const tar = join(tmp, "tree.tar");
    await lane.git.out(["archive", "--format=tar", "-o", tar, sha, "--", ...present]);
    const tree = join(tmp, "tree");
    await mkdir(tree);
    const x = await run("tar", ["-xf", tar, "-C", tree], { cwd: tmp });
    if (x.code !== 0) throw new Failed("error", `could not extract ${sha.slice(0, 12)}: ${firstLine(x.stderr)}`);
    try {
      await rename(tree, dir);
    } catch (e) {
      if (!existsSync(dir)) throw e; // another lanes process made the same snapshot first
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  await prune(base);
  return dir;
}

async function prune(base: string): Promise<void> {
  try {
    const names = (await readdir(base)).filter((n) => !n.startsWith("."));
    if (names.length <= KEEP_TREES) return;
    const dated = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(base, n))).mtimeMs })));
    dated.sort((a, b) => b.t - a.t);
    await Promise.all(dated.slice(KEEP_TREES).map((d) => rm(join(base, d.n), { recursive: true, force: true })));
  } catch {
    // Pruning is housekeeping; a race with another process is harmless.
  }
}
