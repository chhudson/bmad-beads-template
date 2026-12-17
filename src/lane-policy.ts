/**
 * The lane policy (ADR 0007, "The lane policy"): the settings every session `bmad-lanes start`
 * opens gets through `claude --settings`, where no file of the project's can loosen them.
 *
 * The Bash sandbox runs every command and every program it starts; nothing retries outside it, and
 * the session does not start when the sandbox cannot. Commands reach only the hosts a lane needs
 * (GitHub for claims and `land`, npm for the pinned bmad-lanes, PyPI for tickets.py's PyYAML) and
 * the person's own user-settings hosts; a project's `allowedDomains` are ignored under this policy.
 * They write only to the worktree, the temporary folder, npm's and uv's caches, and the main
 * checkout's git folder less its config, hooks, info, HEAD and index (S1).
 */

import { Failed } from "./errors.ts";
import { firstLine, run } from "./proc.ts";

export const LANE_HOSTS = ["github.com", "api.github.com", "raw.githubusercontent.com", "registry.npmjs.org", "pypi.org", "files.pythonhosted.org"];

/** The main checkout's git files a lane never needs to write. */
const DENIED_IN_GIT_DIR = ["config", "hooks", "info", "HEAD", "index"];

export interface PolicyPaths {
  /** npm's cache, as `npm config get cache` reports it. */
  npmCache: string;
  /** uv's cache, as `uv cache dir` reports it. */
  uvCache: string;
  /** The main checkout's git folder, which every worktree of the clone shares. */
  gitDir: string;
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
  permissions: { disableBypassPermissionsMode: "disable" };
  env: { NODE_USE_ENV_PROXY: "1" };
}

export function lanePolicy(p: PolicyPaths): LanePolicy {
  const gitDir = p.gitDir.replace(/\/+$/, "");
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      // gh fails TLS inside the macOS sandbox, and excluding it would run it with the owner's full
      // access; a lane needs no gh (ADR 0007, S1).
      excludedCommands: [],
      network: { allowedDomains: [...LANE_HOSTS], allowLocalBinding: true },
      filesystem: { allowWrite: [p.npmCache, p.uvCache], denyWrite: DENIED_IN_GIT_DIR.map((f) => `${gitDir}/${f}`) },
    },
    permissions: { disableBypassPermissionsMode: "disable" },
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
