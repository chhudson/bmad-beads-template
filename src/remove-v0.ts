/**
 * `bmad-lanes remove-v0`: takes bmad-beads-template v0 out of a project. It is the mechanical half
 * of UPGRADING.md's steps 2 and 3, found by rehearsing the upgrade on a real v0.5 project.
 *
 * In order: refuse unless the tree is clean and the branch is not one that pushes to main; export
 * beads (issues and memories) to an archive outside the repository, and read from it the open work,
 * memories and held-back stories that step 6 carries over; turn beads' git hooks off; `git rm`
 * v0's machinery, and v0's shared files only where they are byte for byte a version v0 shipped;
 * strip bd's marked blocks and bd's Claude Code hook; delete the untracked beads database once it
 * is archived; then list what is left for a person. It stages the removals and commits nothing. If
 * the archive cannot be made, nothing changes. A dry run never runs `bd`: it lists from an archive
 * only when one is already there.
 */

import { existsSync } from "node:fs";
import { readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { MAIN } from "./claims.ts";
import { Failed } from "./errors.ts";
import { Git } from "./git.ts";
import { ASSETS } from "./package-info.ts";
import { run, type RunResult } from "./proc.ts";

/** v0's tools. Removed whether or not the project edited them: none of them works without v0. */
export const V0_MACHINERY = [
  ".beads",
  ".claude/commands/update-template.md",
  ".github/workflows/bmad-beads-bridge.yml",
  ".github/workflows/upstream-canary.yml",
  ".template-version",
  ".template-ignore",
  "UPGRADING.md",
  "docs/BLUEPRINT.md",
  "scripts/bmad_beads.py",
  "scripts/test_bmad_beads.py",
  "scripts/canary.py",
  "scripts/fixtures/canary-epics.md",
  "scripts/fixtures/bd-1.4.0-schema-gate.json",
  "scripts/fixtures/bd-1.4.0-schema-gate.txt",
  "scripts/bootstrap.sh",
  "scripts/update_from_template.py",
  "scripts/test_update_from_template.py",
  "scripts/new_project.py",
  "scripts/test_new_project.py",
] as const;

/** Untracked things v0 leaves in a working tree. */
const V0_UNTRACKED = [".beads", ".beads.gate.lock", ".template-update"] as const;

/** The heading v0 gave its section of AGENTS.md. */
const V0_AGENTS_HEADING = "# Agent operating protocol — BMAD × beads";

/** The block `bd setup` writes into CLAUDE.md and AGENTS.md, markers and the blank lines around it included. */
const BD_BLOCK = /\n*<!-- BEGIN BEADS INTEGRATION[^>]*-->[\s\S]*?<!-- END BEADS INTEGRATION -->\n*/g;

/** A file without bd's blocks: each leaves one blank line behind, none at the end. */
export function withoutBdBlocks(text: string): string {
  const out = text.replace(BD_BLOCK, "\n\n");
  return out === text ? text : out.replace(/\n+$/, "\n");
}

/** What a person still has to look at: the search UPGRADING.md gives, minus BMAD's own folders. */
const V0_MENTION = "bmad_beads|beads|bootstrap\\.sh|update_from_template|(^|[^[:alnum:]_])bd (ready|show|list|prime|close|create|dolt|remember|update)";

/** The same search for text this run writes, which `git grep` cannot read in a dry run. */
const V0_MENTION_RE = new RegExp(V0_MENTION.replace("[:alnum:]", "A-Za-z0-9"), "i");

/** A shared file v0 shipped that the project still needs: named for a person when unedited, never removed. */
const V0_REWRITE: Record<string, string> = {
  "SECURITY.md":
    "exactly as v0 shipped it: it sends vulnerability reports to the template's repository and lists v0's tools as what runs without asking. Write this project's own policy; UPGRADING.md step 7 says what bmad-lanes adds to it",
};

/** Version of each shared file v0 ever shipped, as git blob ids (`assets/v0-files.json`). */
export type KnownBlobs = Record<string, readonly string[]>;

export async function knownV0Blobs(): Promise<KnownBlobs> {
  return (JSON.parse(await readFile(join(ASSETS, "v0-files.json"), "utf8")) as { blobs: KnownBlobs }).blobs;
}

export type V0Action = "remove" | "edit" | "unset" | "delete";

export interface V0Change {
  path: string;
  action: V0Action;
  detail: string;
}

export interface V0Finding {
  path: string;
  detail: string;
}

export interface RemoveV0Result {
  ok: boolean;
  dryRun: boolean;
  root: string;
  /** The beads archive, or null when there was no beads database to archive. */
  archive: { path: string; made: boolean } | null;
  /** Open beads that are not stories, from the archive: UPGRADING.md step 6 moves them. */
  openWork: Array<{ id: string; type: string; labels: string[]; title: string }>;
  /** `bd remember` keys, from the archive: step 6 keeps the ones still true. */
  memories: string[];
  /**
   * Open stories that an open bead other than a story holds back through a `blocks` dependency,
   * from the archive: step 6 marks each one blocked. The bridge's epic markers (`epic-gate`) are
   * left out, since the migrated plan orders the epics. `ref` is the story's, from its title
   * (`Story <ref>: …`), or empty when the title has none.
   */
  heldStories: Array<{ ref: string; story: string; by: string; byType: string; byTitle: string }>;
  changes: V0Change[];
  /** Files that keep v0's content but also hold the project's own: a person edits them. */
  byHand: V0Finding[];
  /** Lines that still mention beads or the bridge, for a person to read. */
  mentions: string[];
  notes: string[];
}

/** Declined before changing anything (exit 3). `result` says what was found. */
export class RemoveV0Refused extends Error {
  readonly result: RemoveV0Result;

  constructor(message: string, result: RemoveV0Result) {
    super(message);
    this.result = result;
  }
}

export interface RemoveV0Options {
  dryRun: boolean;
  /** Where the beads archive goes; default `<parent>/<project>-beads-<date>.jsonl`. An existing file is used as it is. */
  archive?: string | undefined;
  /** For tests: the shared files' known v0 versions, instead of `assets/v0-files.json`. */
  known?: KnownBlobs;
  /** For tests: the date in the default archive name. */
  today?: string;
}

async function tracked(git: Git, path: string): Promise<boolean> {
  return (await git.out(["ls-files", "--", path])) !== "";
}

async function hasBeadsDatabase(root: string): Promise<boolean> {
  const dir = join(root, ".beads");
  if (!existsSync(dir)) return false;
  return (await readdir(dir)).some((n) => n === "embeddeddolt" || n === "dolt" || n === "proxieddb" || n.endsWith(".db"));
}

interface ArchivedBead {
  _type?: string;
  key?: string;
  id?: string;
  status?: string;
  issue_type?: string;
  labels?: string[] | null;
  title?: string;
  dependencies?: Array<{ depends_on_id?: string; type?: string }> | null;
}

function readArchive(text: string): Pick<RemoveV0Result, "openWork" | "memories" | "heldStories"> {
  const openWork: RemoveV0Result["openWork"] = [];
  const memories: string[] = [];
  const beads = new Map<string, ArchivedBead>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line) as ArchivedBead;
    if (r._type === "memory") {
      if (r.key) memories.push(r.key);
      continue;
    }
    if (r.id) beads.set(r.id, r);
    const labels = r.labels ?? [];
    if (r.id && r.status !== "closed" && r.issue_type !== "epic" && !labels.includes("story")) {
      openWork.push({ id: r.id, type: r.issue_type ?? "", labels, title: r.title ?? "" });
    }
  }
  const isStory = (b: ArchivedBead): boolean => (b.labels ?? []).includes("story");
  const heldStories: RemoveV0Result["heldStories"] = [];
  for (const s of beads.values()) {
    if (!isStory(s) || s.status === "closed") continue;
    for (const d of s.dependencies ?? []) {
      const b = d.type === "blocks" && d.depends_on_id ? beads.get(d.depends_on_id) : undefined;
      if (!b?.id || b.status === "closed" || b.issue_type === "epic" || isStory(b) || (b.labels ?? []).includes("epic-gate")) continue;
      const ref = /^Story ([^:]+):/.exec(s.title ?? "")?.[1]?.trim() ?? "";
      heldStories.push({ ref, story: s.id ?? "", by: b.id, byType: b.issue_type ?? "", byTitle: b.title ?? "" });
    }
  }
  return { openWork, memories, heldStories };
}

/** Today's date where this runs, as YYYY-MM-DD: the date a person sees on their clock. */
function localDate(at = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** `path:line:text` for each line of a text this run writes that still mentions v0, as `git grep -n` prints them. */
function mentionsIn(path: string, text: string): string[] {
  return text
    .split("\n")
    .map((line, i) => (V0_MENTION_RE.test(line) ? `${path}:${i + 1}:${line}` : ""))
    .filter(Boolean);
}

/** `.claude/settings.json` without bd's hooks and the bridge's and bd's permissions; undefined when nothing changes. */
export function withoutBd(text: string): string | undefined {
  const s = JSON.parse(text) as { hooks?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>>; permissions?: { allow?: string[] } };
  let changed = false;
  if (s.hooks) {
    for (const [event, groups] of Object.entries(s.hooks)) {
      const kept = groups
        .map((g) => {
          const hooks = (g.hooks ?? []).filter((h) => !/^\s*bd\s/.test(h.command ?? ""));
          if (hooks.length !== (g.hooks ?? []).length) changed = true;
          return { ...g, hooks };
        })
        .filter((g) => g.hooks.length > 0);
      if (kept.length !== groups.length) changed = true;
      if (kept.length) s.hooks[event] = kept;
      else delete s.hooks[event];
    }
    if (Object.keys(s.hooks).length === 0) delete s.hooks;
  }
  if (s.permissions?.allow) {
    const allow = s.permissions.allow.filter((p) => !/bmad_beads\.py/.test(p) && !/^Bash\(bd[\s:)]/.test(p));
    if (allow.length !== s.permissions.allow.length) {
      changed = true;
      if (allow.length) s.permissions.allow = allow;
      else delete s.permissions.allow;
      if (Object.keys(s.permissions).length === 0) delete s.permissions;
    }
  }
  return changed ? `${JSON.stringify(s, null, 2)}\n` : undefined;
}

export async function removeV0(cwd: string, opts: RemoveV0Options): Promise<RemoveV0Result> {
  const top = await new Git(cwd).run(["rev-parse", "--show-toplevel"]);
  const root = top.stdout.trim();
  if (top.code !== 0 || !root) throw new Failed("error", `not inside a git repository: ${cwd}`);
  const git = new Git(root);
  const result: RemoveV0Result = { ok: false, dryRun: opts.dryRun, root, archive: null, openWork: [], memories: [], heldStories: [], changes: [], byHand: [], mentions: [], notes: [] };
  const refuse = (message: string): never => {
    throw new RemoveV0Refused(message, result);
  };

  if (![".template-version", "scripts/bmad_beads.py", ".beads"].some((p) => existsSync(join(root, p)))) {
    refuse("no bmad-beads-template v0 here: no .template-version, scripts/bmad_beads.py or .beads/");
  }
  if ((await git.out(["status", "--porcelain", "--untracked-files=no"])) !== "") {
    refuse("there are uncommitted changes: commit or stash them first, so that this run is easy to review and to undo");
  }
  const branch = (await git.run(["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim();
  const upstream = (await git.run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])).stdout.trim();
  if (!branch || branch === MAIN || upstream.endsWith(`/${MAIN}`)) {
    refuse(
      `run this on a branch of its own that does not push to ${MAIN}: git switch --no-track -c chore/upgrade-to-bmad-lanes origin/${MAIN}` +
        (branch ? ` (${branch}${upstream ? ` tracks ${upstream}` : ""})` : " (HEAD is detached)"),
    );
  }

  // The archive comes first: until it exists, nothing else may change.
  const hadDatabase = await hasBeadsDatabase(root);
  if (hadDatabase) {
    const date = opts.today ?? localDate();
    const path = resolve(root, opts.archive ?? join("..", `${basename(root)}-beads-${date}.jsonl`));
    const inside = relative(root, path);
    if (!inside.startsWith("..") && !isAbsolute(inside)) refuse(`the beads archive must be outside the repository, not ${inside}`);
    const made = !existsSync(path);
    result.archive = { path, made };
    if (made && !opts.dryRun) {
      let r: RunResult | undefined;
      try {
        r = await run("bd", ["export", "--include-memories", "-o", path], { cwd: root });
      } catch (e) {
        refuse(`bd could not be run (${(e as Error).message}), so beads could not be archived and nothing was changed. Export it yourself (bd export --include-memories -o <file>) and pass --archive <file>`);
      }
      if (r && r.code !== 0) {
        refuse(`bd export exited ${r.code}: ${(r.stderr || r.stdout).trim().split("\n")[0]}. Nothing was changed; export it yourself and pass --archive <file>`);
      }
    }
    if (existsSync(path)) Object.assign(result, readArchive(await readFile(path, "utf8")));
    else if (opts.dryRun) {
      result.notes.push(
        "a dry run does not export beads, so it cannot list the open beads, memories and held stories step 6 carries: to see them now, run `bd export --include-memories -o <file>` yourself and pass --archive <file>, which the run then uses as it is",
      );
    }
  }

  const removals: string[] = [];
  const hooksPath = (await git.run(["config", "--local", "--get", "core.hooksPath"])).stdout.trim();
  if (hooksPath) {
    // Compared as real paths: the setting may name the folder through a symlink (macOS's /var is one).
    const abs = resolve(root, hooksPath);
    const within = relative(join(await realpath(root), ".beads"), existsSync(abs) ? await realpath(abs) : abs);
    if (!within.startsWith("..") && !isAbsolute(within)) {
      result.changes.push({ path: "core.hooksPath", action: "unset", detail: `was ${hooksPath}: beads' git hooks no longer run in this clone` });
      if (!opts.dryRun) await git.out(["config", "--local", "--unset", "core.hooksPath"]);
    } else {
      result.notes.push(`core.hooksPath is ${hooksPath}, outside .beads/: left alone`);
    }
  }

  for (const path of V0_MACHINERY) {
    if (await tracked(git, path)) {
      removals.push(path);
      result.changes.push({ path, action: "remove", detail: "v0's machinery" });
    }
  }
  const known = opts.known ?? (await knownV0Blobs());
  /** Files named whole for a person, whose lines are not listed again one by one. */
  const wholeV0 = new Set<string>();
  for (const [path, blobs] of Object.entries(known)) {
    if (!existsSync(join(root, path)) || !(await tracked(git, path))) continue;
    const blob = await git.out(["hash-object", "--", path]);
    const rewrite = V0_REWRITE[path];
    if (rewrite !== undefined) {
      // Edited, it is the project's own now; its lines that still mention v0 are listed below.
      if (blobs.includes(blob)) {
        result.byHand.push({ path, detail: rewrite });
        wholeV0.add(path);
      }
      continue;
    }
    if (blobs.includes(blob)) {
      removals.push(path);
      result.changes.push({ path, action: "remove", detail: "exactly as v0 shipped it" });
      continue;
    }
    const text = await readFile(join(root, path), "utf8");
    if (path === "AGENTS.md") {
      const at = text.split("\n").indexOf(V0_AGENTS_HEADING);
      if (at >= 0) result.byHand.push({ path, detail: `remove v0's section, from line ${at + 1} ("${V0_AGENTS_HEADING.slice(2)}") to its end, after moving any lines of your own out of it` });
    } else if (path.startsWith("_bmad/custom/")) {
      const scalar = /^\s*on_complete\s*=/m.test(text) ? "; it sets on_complete, which would replace the one bmad-lanes adds" : "";
      result.byHand.push({ path, detail: `edited since v0 shipped it: keep only your own lines, none of v0's${scalar}` });
    } else {
      result.byHand.push({ path, detail: "edited since v0 shipped it: keep only your own parts" });
    }
  }
  if (removals.length && !opts.dryRun) await git.out(["rm", "-r", "-q", "--", ...removals]);

  /** What this run writes into files it edits: what is left in them to read, in a dry run too. */
  const written = new Map<string, string>();
  for (const path of ["CLAUDE.md", "AGENTS.md"]) {
    const abs = join(root, path);
    if (removals.includes(path) || !existsSync(abs)) continue;
    const text = await readFile(abs, "utf8");
    const stripped = withoutBdBlocks(text);
    if (stripped !== text) {
      result.changes.push({ path, action: "edit", detail: "removed the block bd setup wrote (BEGIN/END BEADS INTEGRATION)" });
      written.set(path, stripped);
      if (!opts.dryRun) await writeFile(abs, stripped);
    }
  }
  const settings = join(root, ".claude", "settings.json");
  if (existsSync(settings)) {
    try {
      const next = withoutBd(await readFile(settings, "utf8"));
      if (next !== undefined) {
        result.changes.push({ path: ".claude/settings.json", action: "edit", detail: `removed bd's hooks and the bridge's and bd's permissions${next.trim() === "{}" ? "; it is now empty" : ""}` });
        written.set(".claude/settings.json", next);
        if (!opts.dryRun) await writeFile(settings, next);
      }
    } catch (e) {
      result.byHand.push({ path: ".claude/settings.json", detail: `could not be read as JSON (${(e as Error).message}): remove bd's hooks and permissions by hand` });
    }
  }

  const archived = result.archive === null || existsSync(result.archive.path) || opts.dryRun;
  for (const path of V0_UNTRACKED) {
    if (!existsSync(join(root, path))) continue;
    if (path === ".beads" && (!archived || (opts.dryRun && !hadDatabase))) continue;
    result.changes.push({ path, action: "delete", detail: path === ".beads" ? "what was left untracked: the beads database, now archived" : "left untracked by v0" });
    if (!opts.dryRun) await rm(join(root, path), { recursive: true, force: true });
  }

  const grep = await git.run(["grep", "-n", "-I", "-i", "-E", V0_MENTION, "--", ".", ":(exclude)_bmad-output", ":(exclude).claude/skills", ":(exclude)_bmad"]);
  if (grep.code !== 0 && grep.code !== 1) throw new Failed("error", `git grep exited ${grep.code}: ${grep.stderr.trim()}`);
  // Lines of removed files and of files named whole go; files this run edits are read as it leaves
  // them, which `git grep` sees only after a real run.
  const skip = [...removals, ...wholeV0, ...written.keys()];
  const gone = (line: string): boolean => skip.some((p) => line.startsWith(`${p}:`) || line.startsWith(`${p}/`));
  const at = (line: string): [string, number] => {
    const m = /^(.*?):(\d+):/.exec(line);
    return m ? [m[1] ?? "", Number(m[2])] : [line, 0];
  };
  result.mentions = [...grep.stdout.split("\n").filter((l) => l && !gone(l)), ...[...written].flatMap(([p, text]) => mentionsIn(p, text))]
    .sort((a, b) => {
      const [pa, la] = at(a);
      const [pb, lb] = at(b);
      return pa < pb ? -1 : pa > pb ? 1 : la - lb;
    })
    .map((l) => (l.length > 160 ? `${l.slice(0, 157)}...` : l));

  result.notes.push(
    "nothing is committed: review with `git status` and `git diff --cached`, edit what is listed under byHand and mentions, then commit",
    "next, UPGRADING.md step 4: npx -y bmad-method@7.2.1 install -m method -t claude-code -y --no-telemetry, then ask your agent for `bmad setup` and `bmad migrate method`",
  );
  if (result.openWork.length || result.memories.length) {
    const held = result.heldStories.length ? `, and marks the ${result.heldStories.length} held stories blocked` : "";
    result.notes.push(`UPGRADING.md step 6 carries the ${result.openWork.length} open beads and ${result.memories.length} memories listed here into BMAD 7, once its ticket tree exists${held}`);
  }
  result.ok = true;
  return result;
}
