/**
 * BMAD's own readiness, through its own `tickets.py`, which lanes calls and never copies
 * (ADR 0001). Its JSON is checked against the shapes below at the boundary, so a change in a new
 * BMAD release fails loudly instead of being misread.
 *
 * Readiness is read from a snapshot: the plan folder of the commit being read, and the BMAD
 * install (`_bmad/`, the code that runs) of a trusted commit, extracted once under the clone's
 * git directory. For origin/main the two are the same commit. For a pull request the code is
 * always the base's: a branch's own `_bmad/` is data an author controls, so it is never run, and
 * a branch cannot rewrite the rule that judges it. The initiative is always named explicitly, so
 * the snapshot needs no personal config, which is what made spike 2 prefer a linked worktree.
 */

import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Failed } from "./errors.ts";
import type { Lane } from "./lane.ts";
import { extractChecked } from "./objects.ts";
import { firstLine, run } from "./proc.ts";

const TICKETS_PY = join("_bmad", "method", "scripts", "tickets.py");

/** The statuses at which a ticket's work is on the branch it was read from. */
export const LANDED_STATUSES: ReadonlySet<string> = new Set(["built", "done"]);

export interface Row {
  ref: string;
  /** The ticket's id within its epic, when it has one: a number, or a string such as `2a`. */
  id: number | string | null;
  epic: string;
  title: string;
  status: string;
  hitl: boolean;
  plan_checkpoint: boolean;
  done_checkpoint: boolean;
  /**
   * On a blocked row, its unmet prerequisites as the plan writes `after`: the bare id of a ticket in
   * the same epic (`2`, `"2a"`), a ref into another epic, or an epic's folder.
   */
  waitingOn: Array<string | number>;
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
  const id = o["id"];
  if (id !== undefined && id !== null && typeof id !== "number" && typeof id !== "string") changed(`${path}.id`, "a number, a string or null", id);
  return {
    ref: String(ref),
    id: id ?? null,
    epic: text(o["epic"], `${path}.epic`),
    title: text(o["title"], `${path}.title`),
    status: text(o["status"], `${path}.status`),
    hitl: flag(o["hitl"], `${path}.hitl`),
    plan_checkpoint: flag(o["plan_checkpoint"], `${path}.plan_checkpoint`),
    done_checkpoint: flag(o["done_checkpoint"], `${path}.done_checkpoint`),
    waitingOn: waiting(o["waiting_on"], `${path}.waiting_on`),
  };
}

function waiting(x: unknown, path: string): Array<string | number> {
  if (x === undefined) return [];
  if (!Array.isArray(x)) changed(path, "an array", x);
  return x.map((y, i) => (typeof y === "string" || typeof y === "number" ? y : changed(`${path}[${i}]`, "a string or a number", y)));
}

function rows(x: unknown, path: string): Row[] {
  if (!Array.isArray(x)) changed(path, "an array", x);
  return x.map((y, i) => row(y, `${path}[${i}]`));
}

export interface RunOpts {
  /**
   * Ignore uv's config files. The gate sets it: in CI the folders around the snapshot are the pull
   * request's checkout, and uv would read a `uv.toml` or `pyproject.toml` its author planted there,
   * a package index for example. Lanes on a person's own machine leave it off, since that
   * project's uv config is theirs and may be needed.
   */
  isolated?: boolean;
}

async function tickets(root: string, args: string[], opts: RunOpts = {}): Promise<Record<string, unknown>> {
  const script = join(root, TICKETS_PY);
  if (!existsSync(script)) throw new Failed("error", `BMAD 7 is not installed in ${root}: no ${TICKETS_PY}`);
  const uv = ["run", "--quiet", ...(opts.isolated ? ["--no-config"] : []), script, "--project-root", root, ...args];
  const r = await run("uv", uv, { cwd: root });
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
export async function next(root: string, initiative: string, opts: RunOpts = {}): Promise<Next> {
  const d = await tickets(root, ["next", initiative], opts);
  return {
    folder: text(d["folder"], "next.folder"),
    ready: rows(d["ready_to_start"], "next.ready_to_start"),
    inProgress: rows(d["in_progress"], "next.in_progress"),
    blocked: rows(d["blocked"], "next.blocked"),
    refine: rows(d["ready_to_refine"] ?? [], "next.ready_to_refine"),
  };
}

/** `tickets.py status` on a project root, for one initiative. */
export async function status(root: string, initiative: string, opts: RunOpts = {}): Promise<Status> {
  const d = await tickets(root, ["status", initiative], opts);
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

/**
 * Whether the plan at `sha` holds `initiative` as a folder where `tickets.py <command> <initiative>`
 * looks for it first: under the output folder, or as a path from the project root. The snapshot
 * tickets.py reads holds only `_bmad/` and the output folder (`treeAt`), so a path from the root
 * counts only inside the output folder: another folder of main is no initiative. A name with an
 * empty, `.` or `..` part names no folder in the plan.
 */
export async function hasInitiative(lane: Lane, sha: string, initiative: string): Promise<boolean> {
  if (initiative.split("/").some((p) => p === "" || p === "." || p === "..")) return false;
  // Git finds no `a//b` in a tree, where BMAD's paths read `a/` as `a`.
  const folder = (await outputFolder(lane, sha)).replace(/\/+$/, "");
  const paths = folder ? [`${folder}/${initiative}`] : [];
  if (!folder || initiative.startsWith(`${folder}/`)) paths.push(initiative);
  for (const path of paths) {
    const r = await lane.git.run(["cat-file", "-t", `${sha}:${path}`]);
    if (r.code === 0 && r.stdout.trim() === "tree") return true;
  }
  return false;
}

const KEEP_TREES = 32;

/** Whether `path` exists in the tree of commit `sha`. */
async function exists(lane: Lane, sha: string, path: string): Promise<boolean> {
  return (await lane.git.run(["cat-file", "-e", `${sha}:${path}`])).code === 0;
}

/** Snapshots made outside the cache, removed when this process ends. */
const ownSnapshots = new Set<string>();
process.once("exit", () => {
  for (const d of ownSnapshots) rmSync(d, { recursive: true, force: true });
});

function denied(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return code === "EACCES" || code === "EPERM" || code === "EROFS";
}

/**
 * Writes each `[commit, path]` of `parts` into `tree`, every git object on the way checked against
 * its id (objects.ts): lanes runs what it writes, outside a lane's sandbox too.
 */
async function extract(lane: Lane, parts: Array<[string, string]>, tree: string): Promise<void> {
  await mkdir(tree);
  for (const [from, path] of parts) {
    const commit = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(from) ? from : await lane.git.out(["rev-parse", "--verify", `${from}^{commit}`]);
    await extractChecked(lane, commit, path, tree);
  }
}

/**
 * A snapshot of the plan at `sha` with the BMAD install of `trusted` (by default `sha` itself),
 * made once and then reused. The output folder's location is read from `trusted` too.
 *
 * The cache lives in the clone's git folder, and lanes runs the `tickets.py` it holds. A lane that
 * `bmad-lanes start` opened may not write it (ADR 0007, the lane policy): lanes outside the sandbox,
 * such as the plugin's hooks, would run what a lane's agent put there. There lanes reads a snapshot
 * the cache already has, or makes one of its own in the temporary folder, used by this process only.
 * The cache is `snapshots`: 1.1.0 trusts no snapshot an earlier lanes extracted without checking
 * each object (`extract`).
 */
export async function treeAt(lane: Lane, sha: string, trusted: string = sha): Promise<string> {
  const base = join(lane.commonDir, "lanes", "snapshots");
  const dir = join(base, trusted === sha ? sha : `${sha}-run-by-${trusted}`);
  if (existsSync(dir)) return dir;

  if (!(await exists(lane, trusted, "_bmad"))) throw new Failed("error", `BMAD is not installed at ${trusted.slice(0, 12)}: no _bmad/`);
  const folder = await outputFolder(lane, trusted);
  const parts: Array<[string, string]> = [[trusted, "_bmad"]];
  if (await exists(lane, sha, folder)) parts.push([sha, folder]);

  let tmp: string;
  try {
    await mkdir(base, { recursive: true });
    tmp = await mkdtemp(join(base, ".tmp-"));
  } catch (e) {
    if (!denied(e)) throw e;
    const own = await mkdtemp(join(tmpdir(), "bmad-lanes-tree-"));
    ownSnapshots.add(own);
    await extract(lane, parts, join(own, "tree"));
    return join(own, "tree");
  }
  try {
    const tree = join(tmp, "tree");
    await extract(lane, parts, tree);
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

/**
 * A ticket container's folder name, as BMAD 7.2.1's `tickets.py` matches it (`CONTAINER_DIR_RE`):
 * `program-`, `initiative-` or `epic-`, then a name.
 */
export const CONTAINER_NAME = /^(?:program|initiative|epic)-[^/]+$/;

/**
 * The ticket containers in the plan at `sha`, as BMAD's `top_level_containers` finds them: each top
 * folder of the output folder that is named as a container and keeps its own `<folder>.md`. Another
 * folder that keeps its own file, such as `migration-v6-v7/`, which BMAD's migration leaves behind,
 * is no container, and `tickets.py` refuses to read one.
 */
export async function containers(lane: Lane, sha: string, folder: string): Promise<string[]> {
  const listed = await lane.git.run(["ls-tree", "-d", "--name-only", sha, "--", `${folder}/`]);
  const names = listed.stdout.split("\n").filter(Boolean).map((p) => p.slice(p.lastIndexOf("/") + 1));
  const found: string[] = [];
  for (const name of names) if (CONTAINER_NAME.test(name) && (await exists(lane, sha, `${folder}/${name}/${name}.md`))) found.push(name);
  return found;
}
