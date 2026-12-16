/**
 * `bmad-lanes install` and `update`: write the files a project needs and own them (ADR 0001,
 * "Distribution").
 *
 * Owned: the ticket-gate workflow and the `.lanes/lanes` command, whole; and one marked section
 * each of AGENTS.md, BMAD's team rules (`_bmad/custom/rules.toml`), `.gitattributes` and
 * `.gitignore`. Outside the repository, each clone gets the pre-push guard in its git folder and a
 * hook that runs it (`ensureHook`); neither is versioned, so neither is in the manifest. `.lanes/installed.json` records the version and a hash of what was written to each.
 * A later run rewrites an owned file only while it still matches that hash. One edited by hand,
 * or one at an owned path that bmad-lanes did not write, is refused unless `force` is set. If
 * anything is refused, nothing is written: a run changes everything it planned or nothing.
 */

import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { Failed } from "./errors.ts";
import { Git } from "./git.ts";
import { ASSETS, VERSION } from "./package-info.ts";
import { testChecks } from "./workflows.ts";

export const MANIFEST = ".lanes/installed.json";
export const WORKFLOW = ".github/workflows/lanes-gate.yml";
export const COMMAND = ".lanes/lanes";
export const AGENTS = "AGENTS.md";
export const RULES = "_bmad/custom/rules.toml";
export const GITATTRIBUTES = ".gitattributes";
export const GITIGNORE = ".gitignore";
/** The pre-push guard, kept in the clone's git folder: no checkout can change it. */
export const GUARD = "bmad-lanes/pre-push";
/** Where `bmad-lanes lane <name>` puts lane worktrees; the .gitignore section hides them. */
export const WORKTREES = ".lanes/worktrees";
/** The first line after the shebang of the per-clone hook that runs GUARD; how it is recognised. */
const SHIM_MARK = "# bmad-lanes pre-push shim";
const TICKETS_PY = "_bmad/method/scripts/tickets.py";
/**
 * Claude Code's import of AGENTS.md: `@AGENTS.md` at the start of a line or after a space. A file
 * that only names AGENTS.md, or shows the import inside a code span, imports nothing.
 */
const IMPORTS_AGENTS = /(?:^|\s)@(?:\.\/)?AGENTS\.md(?=\s|$)/m;
const NOTE = "written by bmad-lanes; `bmad-lanes update` rewrites this section";

interface Markers {
  begin: string;
  end: string;
}
const HTML_MARKERS: Markers = { begin: `<!-- bmad-lanes:begin (${NOTE}) -->`, end: "<!-- bmad-lanes:end -->" };
const HASH_MARKERS: Markers = { begin: `# bmad-lanes:begin (${NOTE})`, end: "# bmad-lanes:end" };

export type Action = "create" | "update" | "unchanged" | "refused";

export interface Change {
  path: string;
  action: Action;
  detail: string;
}

export interface InstallResult {
  ok: boolean;
  version: string;
  root: string;
  dryRun: boolean;
  changes: Change[];
  notes: string[];
}

/** Some owned files were refused, so nothing was written. `result` says which, and why. */
export class InstallRefused extends Error {
  readonly result: InstallResult;

  constructor(result: InstallResult) {
    const n = result.changes.filter((c) => c.action === "refused").length;
    super(`${n} file(s) refused; nothing was written`);
    this.result = result;
  }
}

interface Manifest {
  bmadLanes: 1;
  version: string;
  /** Path to the sha256 of what bmad-lanes last wrote there: a whole file, or AGENTS.md's section. */
  owned: Record<string, string>;
}

interface Item {
  path: string;
  kind: "file" | "section";
  /** What bmad-lanes writes: the file, or the section with its markers. */
  want: string;
  mode?: number;
  markers?: Markers;
}

function asSection(body: string, m: Markers): string {
  return `${m.begin}\n${body.trimEnd()}\n${m.end}\n`;
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

async function asset(name: string, version: string): Promise<string> {
  return (await readFile(join(ASSETS, name), "utf8")).replaceAll("__LANES_VERSION__", version);
}

async function items(version: string): Promise<Item[]> {
  return [
    { path: WORKFLOW, kind: "file", want: await asset("github/workflows/lanes-gate.yml", version) },
    { path: COMMAND, kind: "file", want: await asset("lanes.sh", version), mode: 0o755 },
    { path: AGENTS, kind: "section", want: asSection(await asset("agents-section.md", version), HTML_MARKERS), markers: HTML_MARKERS },
    { path: RULES, kind: "section", want: asSection(await asset("bmad-rules.toml", version), HASH_MARKERS), markers: HASH_MARKERS },
    { path: GITATTRIBUTES, kind: "section", want: asSection(await asset("gitattributes", version), HASH_MARKERS), markers: HASH_MARKERS },
    { path: GITIGNORE, kind: "section", want: asSection(await asset("gitignore", version), HASH_MARKERS), markers: HASH_MARKERS },
  ];
}

/** A file's bmad-lanes section, with its markers, or undefined when it has none. */
function section(text: string, path: string, m: Markers): { start: number; end: number; body: string } | undefined {
  const begins = text.split(m.begin).length - 1;
  const ends = text.split(m.end).length - 1;
  if (begins === 0 && ends === 0) return undefined;
  if (begins !== 1 || ends !== 1) throw new Failed("error", `${path} has ${begins} begin and ${ends} end markers of the bmad-lanes section; it needs one of each`);
  const start = text.indexOf(m.begin);
  const endAt = text.indexOf(m.end);
  if (endAt < start) throw new Failed("error", `${path}: the bmad-lanes section's end marker comes before its begin marker`);
  let end = endAt + m.end.length;
  if (text[end] === "\n") end += 1;
  return { start, end, body: text.slice(start, end) };
}

/**
 * Refuses a path, or any folder on the way to it from the repository root, that is a symlink. A
 * repository can carry symlinks, and writing through one would write outside it: a dangling
 * `.lanes/lanes` reads as missing, so a naive install would create the file at the far end.
 * `--force` does not override this.
 */
async function noSymlinks(root: string, rel: string): Promise<void> {
  const parts = rel.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const prefix = parts.slice(0, i).join("/");
    let isLink: boolean;
    try {
      isLink = (await lstat(join(root, prefix))).isSymbolicLink();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    if (isLink) throw new Failed("error", `${prefix} is a symlink, and bmad-lanes never writes through one: replace it with a real ${i < parts.length ? "folder" : "file"} first`);
  }
}

async function readManifest(root: string): Promise<Manifest | undefined> {
  const path = join(root, MANIFEST);
  if (!existsSync(path)) return undefined;
  try {
    const m = JSON.parse(await readFile(path, "utf8")) as Manifest;
    if (m.bmadLanes !== 1 || typeof m.owned !== "object" || m.owned === null) throw new Error("unknown format");
    return m;
  } catch (e) {
    throw new Failed("error", `${MANIFEST} cannot be read (${(e as Error).message}); remove it and run install with --force`);
  }
}

export interface InstallOptions {
  /** `update` requires an earlier install; `install` does not. */
  mode: "install" | "update";
  force: boolean;
  dryRun: boolean;
  /** For tests: write as this version instead of the package's own. */
  version?: string;
}

export async function install(cwd: string, opts: InstallOptions): Promise<InstallResult> {
  const top = await new Git(cwd).run(["rev-parse", "--show-toplevel"]);
  const root = top.stdout.trim();
  if (top.code !== 0 || !root) throw new Failed("error", `not inside a git repository: ${cwd}`);
  if (!existsSync(join(root, TICKETS_PY))) {
    // BMAD's installer only copies its skills; `_bmad/`, tickets.py included, comes from its setup.
    throw new Failed(
      "error",
      `BMAD 7 is not set up in ${root}: install it (npx bmad-method install), set it up (start your coding agent and say "bmad setup"), then run bmad-lanes again`,
    );
  }
  for (const path of [WORKFLOW, COMMAND, AGENTS, RULES, GITATTRIBUTES, GITIGNORE, MANIFEST]) await noSymlinks(root, path);
  const manifest = await readManifest(root);
  if (opts.mode === "update" && !manifest) throw new Failed("error", `bmad-lanes is not installed here (no ${MANIFEST}): run install`);
  const version = opts.version ?? VERSION;

  const changes: Change[] = [];
  const writes: Array<{ path: string; text: string; mode?: number }> = [];
  const owned: Record<string, string> = {};
  for (const item of await items(version)) {
    const abs = join(root, item.path);
    const file = existsSync(abs) ? await readFile(abs, "utf8") : undefined;
    const markers = item.markers ?? HTML_MARKERS;
    const found = item.kind === "file" ? file : file === undefined ? undefined : section(file, item.path, markers)?.body;
    const recorded = manifest?.owned[item.path];
    owned[item.path] = sha(item.want);

    let action: Action;
    let detail: string;
    if (found === undefined) {
      action = "create";
      detail = item.kind === "section" && file !== undefined ? "adds the bmad-lanes section" : "new";
    } else if (found === item.want) {
      action = "unchanged";
      detail = "current";
    } else if (recorded !== undefined && sha(found) === recorded) {
      action = "update";
      detail = `to bmad-lanes ${version}`;
    } else if (opts.force) {
      action = "update";
      detail = recorded === undefined ? "overwrites a file bmad-lanes did not write (--force)" : "overwrites edits made by hand (--force)";
    } else {
      action = "refused";
      detail =
        recorded === undefined
          ? `exists and was not written by bmad-lanes; move it aside, or run again with --force to replace it`
          : `was edited since bmad-lanes wrote it; make the change in bmad-lanes instead, or run again with --force to drop the edits`;
    }
    changes.push({ path: item.path, action, detail });

    if (action === "create" || action === "update") {
      let text = item.want;
      if (item.kind === "section" && file !== undefined) {
        const s = section(file, item.path, markers);
        text = s ? file.slice(0, s.start) + item.want + file.slice(s.end) : `${file.trimEnd()}\n\n${item.want}`;
      }
      writes.push({ path: item.path, text, ...(item.mode === undefined ? {} : { mode: item.mode }) });
    } else if (action === "unchanged" && item.mode !== undefined) {
      writes.push({ path: item.path, text: item.want, mode: item.mode }); // restores a lost executable bit
    }
  }

  const notes: string[] = [];
  const claude = join(root, "CLAUDE.md");
  if (existsSync(claude) && !IMPORTS_AGENTS.test(await readFile(claude, "utf8"))) {
    notes.push(
      "CLAUDE.md does not import AGENTS.md, and Claude Code reads AGENTS.md only when there is no CLAUDE.md, so its Lanes section does not reach Claude: add a line `@AGENTS.md` to CLAUDE.md, or, if AGENTS.md is too large to load in every session, a line telling Claude to read its Lanes section before claiming, building or landing a ticket",
    );
  }
  const refused = changes.filter((c) => c.action === "refused");
  const result: InstallResult = { ok: refused.length === 0, version, root, dryRun: opts.dryRun, changes, notes };
  if (refused.length > 0) throw new InstallRefused(result);
  // The manifest is a file to commit like the others, so the list names it too.
  const manifestText = `${JSON.stringify({ bmadLanes: 1, version, owned } satisfies Manifest, null, 2)}\n`;
  const manifestNow = existsSync(join(root, MANIFEST)) ? await readFile(join(root, MANIFEST), "utf8") : undefined;
  changes.push({
    path: MANIFEST,
    action: manifestNow === undefined ? "create" : manifestNow === manifestText ? "unchanged" : "update",
    detail: "what bmad-lanes wrote, so that update can tell its files from edits",
  });
  if (!opts.dryRun) {
    for (const w of writes) {
      const abs = join(root, w.path);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, w.text);
      if (w.mode !== undefined) await chmod(abs, w.mode);
    }
    await mkdir(dirname(join(root, MANIFEST)), { recursive: true });
    await writeFile(join(root, MANIFEST), manifestText);
  }
  const wrote = changes.some((c) => c.action === "create" || c.action === "update");
  const hook = await ensureHook(root, opts.dryRun, version);
  changes.push(...hook.changes);
  if (hook.note) notes.push(hook.note);
  if (!opts.dryRun && wrote) {
    // A ruleset already requires the gate of a workflow that is only rewritten (F11).
    const newGate = changes.find((c) => c.path === WORKFLOW)?.action === "create";
    notes.push(
      `commit these files on a branch and land it through a pull request: the pre-push guard refuses pushes straight to main (\`git push --no-verify\` overrides it once)${newGate ? `. Once ${WORKFLOW} is on main, run \`npx bmad-lanes@${version} protect\` to make its check required` : ""}`,
    );
  }
  if (!testChecks(await projectWorkflows(root)).found) {
    notes.push(
      `nothing in CI runs this project's tests: no workflow here but the ticket gate runs on pull_request, and the gate checks the ticket, not the code. Add one that runs the tests on pull_request and on push to main (the bmad-lanes README, "Setting up a project", says what it needs, and it can be a ticket in the plan), then \`npx bmad-lanes@${version} protect --require-check <its check>\` makes it required`,
    );
  }
  return result;
}

/** The text of every workflow in the checkout but the gate's. */
async function projectWorkflows(root: string): Promise<string[]> {
  const dir = join(root, dirname(WORKFLOW));
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((n) => /\.ya?ml$/.test(n) && join(dirname(WORKFLOW), n) !== WORKFLOW);
  return Promise.all(names.map((n) => readFile(join(dir, n), "utf8")));
}

const RUN_GUARD = `"$(git rev-parse --path-format=absolute --git-common-dir)/${GUARD}" "$@"`;

const SHIM = `#!/bin/sh
${SHIM_MARK}: runs the guard bmad-lanes keeps in this clone's git folder.
# Written by bmad-lanes into this clone's hooks folder, which git does not version. It never runs
# a file from the checkout, so no branch can change what runs here.
guard="$(git rev-parse --path-format=absolute --git-common-dir)/${GUARD}"
[ -x "$guard" ] || exit 0
exec "$guard" "$@"
`;

async function put(path: string, text: string, dryRun: boolean): Promise<Action> {
  const current = existsSync(path) ? await readFile(path, "utf8") : undefined;
  const action: Action = current === text ? "unchanged" : current === undefined ? "create" : "update";
  if (!dryRun) {
    if (action !== "unchanged") {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    await chmod(path, 0o755);
  }
  return action;
}

/**
 * Puts the pre-push guard into this clone's git folder, and a hook that runs it into the clone's
 * hooks folder, which all of its worktrees share. Both live where no checkout can change them:
 * a hook that ran a file from the working tree would run whatever the checked-out branch carried.
 * A pre-push hook that bmad-lanes did not write, or hooks kept elsewhere with `core.hooksPath`
 * (husky, for one), are left alone, with a note saying the one line to add.
 */
export async function ensureHook(root: string, dryRun: boolean, version: string = VERSION): Promise<{ changes: Change[]; note?: string }> {
  const git = new Git(root);
  const common = (await git.out(["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
  const guardAction = await put(join(common, GUARD), await asset("pre-push", version), dryRun);
  const changes: Change[] = [{ path: `(this clone's git folder)/${GUARD}`, action: guardAction, detail: "the guard: refuses pushes to main and to refs/claims/" }];

  const label = "(this clone's hooks)/pre-push";
  const add = `add the line ${RUN_GUARD} to it, passing its standard input through`;
  const custom = (await git.run(["config", "--get", "core.hooksPath"])).stdout.trim();
  if (custom) {
    changes.push({ path: label, action: "unchanged", detail: `hooks live in ${custom} (core.hooksPath); not touched` });
    return { changes, note: `this clone keeps its hooks in ${custom}: to get the bmad-lanes guard, ${add.replace("to it", "to the pre-push hook there")}` };
  }
  const path = join(common, "hooks", "pre-push");
  const current = existsSync(path) ? await readFile(path, "utf8") : undefined;
  if (current !== undefined && !current.includes(SHIM_MARK)) {
    changes.push({ path: label, action: "unchanged", detail: "a pre-push hook bmad-lanes did not write is there; not touched" });
    return { changes, note: `this clone already has a pre-push hook: to get the bmad-lanes guard, ${add}` };
  }
  changes.push({ path: label, action: await put(path, SHIM, dryRun), detail: "runs the guard before every push from this clone" });
  return { changes };
}
