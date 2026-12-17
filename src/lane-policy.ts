/**
 * The lane policy (ADR 0007, "The lane policy"): the settings every session `bmad-lanes start`
 * opens gets through `claude --settings`, where no file of the project's can loosen them.
 *
 * The Bash sandbox runs every command and every program it starts; nothing retries outside it, and
 * the session does not start when the sandbox cannot. Commands reach only the hosts a lane needs
 * (GitHub for claims and `land`, npm for the pinned bmad-lanes, PyPI for tickets.py's PyYAML) and
 * the person's own user-settings hosts; a project's `allowedDomains` are ignored under this policy.
 * They write only to the worktree, the temporary folder, npm's and uv's caches, and the main
 * checkout's git folder less the files and folders `lanePolicy` names (S1).
 *
 * Programs outside the sandbox read some of what a lane could write: git in the clone, the lanes
 * that the plugin's hooks, `start` and the person run, and the next Claude Code session in the
 * worktree. So a lane may not write the git files that configure or run code, bmad-lanes' snapshot
 * cache (whose tickets.py lanes runs), or the worktree's Claude Code configuration, whether through
 * a command or through Claude's own file tools (security review of 041b1e5, 2026-12-17). Claude
 * Code already refuses most of these to sandboxed commands; the policy names them so that a change
 * of that default does not open them.
 */

import { Failed } from "./errors.ts";
import { firstLine, run } from "./proc.ts";

export const LANE_HOSTS = ["github.com", "api.github.com", "raw.githubusercontent.com", "registry.npmjs.org", "pypi.org", "files.pythonhosted.org"];

/** In the main checkout's git folder: files a lane never writes, and folders it never writes in. */
const GIT_FILES = ["config", "config.worktree", "HEAD", "index", "commondir", "gitdir", "objects/info/alternates"];
/**
 * `remotes` and `branches` define remotes the old way; `rebase-merge`, `rebase-apply` and
 * `sequencer` hold the main checkout's own operations in progress, whose todo lists can run commands.
 */
const GIT_FOLDERS = ["hooks", "info", "modules", "lanes", "remotes", "branches", "rebase-merge", "rebase-apply", "sequencer"];

/** In each worktree's git folder, what points git at the clone's git folder, and so at a config. */
const POINTERS = ["commondir", "gitdir", "config.worktree"];

export interface PolicyPaths {
  /** npm's cache, as `npm config get cache` reports it. */
  npmCache: string;
  /** uv's cache, as `uv cache dir` reports it. */
  uvCache: string;
  /** The main checkout's git folder, which every worktree of the clone shares. */
  gitDir: string;
  /** The lane's worktree. */
  worktree: string;
  /** Every worktree's git folder, `<gitDir>/worktrees/<name>`, as the main checkout records them, the lane's own included. */
  laneGitDirs: string[];
}

export interface LanePolicy {
  sandbox: {
    enabled: true;
    failIfUnavailable: true;
    allowUnsandboxedCommands: false;
    excludedCommands: string[];
    network: { allowedDomains: string[]; allowLocalBinding: true };
    filesystem: { allowWrite: string[]; denyWrite: string[] };
  };
  permissions: { disableBypassPermissionsMode: "disable"; deny: string[] };
  env: { NODE_USE_ENV_PROXY: "1" };
}

const bare = (p: string): string => p.replace(/\/+$/, "");

export function lanePolicy(p: PolicyPaths): LanePolicy {
  const git = bare(p.gitDir);
  const lane = bare(p.worktree);
  const files = [
    ...GIT_FILES.map((f) => `${git}/${f}`),
    // Each worktree's by exact path, since Linux reads no wildcard in denyWrite; and by wildcard,
    // which covers on macOS a lane made after this one started.
    ...[...new Set(p.laneGitDirs.map(bare))].flatMap((d) => POINTERS.map((f) => `${d}/${f}`)),
    ...POINTERS.map((f) => `${git}/worktrees/*/${f}`),
    // The lane's `.git` file points git at its git folder; `.mcp.json` names servers Claude Code
    // runs outside the sandbox.
    `${lane}/.git`,
    `${lane}/.mcp.json`,
  ];
  // `.claude` holds settings, skills and agents, whose hooks Claude Code runs outside the sandbox.
  const folders = [...GIT_FOLDERS.map((f) => `${git}/${f}`), `${lane}/.claude`];
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      // gh fails TLS inside the macOS sandbox, and excluding it would run it with the owner's full
      // access; a lane needs no gh (ADR 0007, S1).
      excludedCommands: [],
      network: { allowedDomains: [...LANE_HOSTS], allowLocalBinding: true },
      filesystem: { allowWrite: [p.npmCache, p.uvCache], denyWrite: [...files, ...folders].sort() },
    },
    // The same paths for Claude's file tools, which run outside the sandbox. A `//` rule names an
    // absolute path, and an Edit rule covers every tool that edits files. Claude Code applies Edit
    // rules to sandboxed commands too, so these name nothing git writes from the lane: a deny on
    // the whole git folder stopped commits (measured 2026-12-17).
    permissions: {
      disableBypassPermissionsMode: "disable",
      deny: [...files.map((f) => `Edit(/${f})`), ...folders.map((d) => `Edit(/${d}/**)`)].sort(),
    },
    // Node's fetch, which `land` uses, goes through the sandbox's proxy only with this set.
    env: { NODE_USE_ENV_PROXY: "1" },
  };
}

async function ask(cmd: string, args: string[], cwd: string): Promise<string> {
  let r;
  try {
    r = await run(cmd, args, { cwd });
  } catch {
    throw new Failed("error", `cannot run ${cmd}, which a lane needs: is it on PATH?`);
  }
  const out = firstLine(r.stdout);
  if (r.code !== 0 || !out.startsWith("/")) {
    throw new Failed("error", `\`${cmd} ${args.join(" ")}\` exited ${r.code} without a folder: ${firstLine(r.stderr) || out}`);
  }
  return out;
}

/** npm's and uv's caches, asked of the tools themselves: a person may have moved either. */
export async function cacheFolders(cwd: string): Promise<{ npmCache: string; uvCache: string }> {
  const [npmCache, uvCache] = await Promise.all([ask("npm", ["config", "get", "cache"], cwd), ask("uv", ["cache", "dir"], cwd)]);
  return { npmCache, uvCache };
}
