/**
 * `bmad-lanes lane <name>`: a new lane, as a git worktree of this clone (ADR 0001, "Lanes").
 *
 * The worktree goes in `.lanes/worktrees/<name>` of the main checkout, which the installed
 * .gitignore section hides, detached at a freshly fetched origin/main. It needs nothing more: a
 * claim switches it to its ticket's branch, BMAD reads the main checkout's personal config from a
 * linked worktree, and the clone's pre-push hook covers every worktree. The lane's id ends with
 * `<name>`, so the name must be unique on this machine.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveInitiative } from "./bmad.ts";
import { Failed } from "./errors.ts";
import { Git } from "./git.ts";
import { COMMAND, ensureHook, WORKTREES, type Change } from "./install.ts";
import { openLane } from "./lane.ts";

export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export interface LaneSetup {
  ok: true;
  name: string;
  path: string;
  lane: string;
  main: string;
  initiative: string | null;
  hook: Change[];
  notes: string[];
}

/** The main checkout of the clone `cwd` belongs to: the first entry of `git worktree list`. */
export async function mainCheckout(cwd: string): Promise<string> {
  const r = await new Git(cwd).run(["worktree", "list", "--porcelain"]);
  const first = /^worktree (.+)$/m.exec(r.stdout)?.[1];
  if (r.code !== 0 || !first) throw new Failed("error", `not inside a git repository: ${cwd}`);
  return first;
}

export async function newLane(cwd: string, name: string, opts: { initiative?: string | undefined }): Promise<LaneSetup> {
  if (!NAME.test(name)) {
    throw new Failed("error", `"${name}" cannot name a lane: use letters, digits, ".", "_" and "-", starting with a letter or digit`);
  }
  const root = await mainCheckout(cwd);
  const git = new Git(root);
  const path = join(root, WORKTREES, name);
  if (existsSync(path)) throw new Failed("error", `${join(WORKTREES, name)} exists already: pick another name, or remove it with git worktree remove`);

  const fetched = await git.run(["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  if (fetched.code !== 0) throw new Failed("unreachable", `cannot fetch main from origin: ${fetched.stderr.trim()}`);
  const main = await git.out(["rev-parse", "refs/remotes/origin/main"]);
  if (!(await git.test(["cat-file", "-e", `${main}:${COMMAND}`]))) {
    throw new Failed("error", `bmad-lanes is not on origin/main yet: land the files \`bmad-lanes install\` wrote, then make lanes`);
  }

  await git.out(["worktree", "add", "--quiet", "--detach", path, main]);
  const hook = await ensureHook(root, false);
  const notes: string[] = [];
  if (hook.note) notes.push(hook.note);
  if (!(await git.test(["check-ignore", "--quiet", join(WORKTREES, name)]))) {
    notes.push(`${WORKTREES}/ is not ignored in this checkout yet, so git status here lists the lane: pull main, which has the .gitignore section`);
  }

  const lane = await openLane(path);
  let initiative: string | null = null;
  try {
    initiative = await resolveInitiative(lane, opts.initiative);
  } catch {
    notes.push("BMAD has no active initiative here: set core.active_initiative in _bmad/custom/config.user.toml of the main checkout, or pass --initiative to lanes");
  }
  return { ok: true, name, path, lane: lane.id, main, initiative, hook: hook.changes, notes };
}
