/**
 * The host adapter: the operations that touch the forge rather than git (ADR 0001). `none` skips
 * them, for the hermetic suite and plain git remotes; `github` is the default.
 *
 * Built so far: opening the lane's pull request or marking it ready for review (`land`), and
 * listing the open pull requests, which decides whether a `landing` claim still lives (ADR 0003).
 * Not built: arming auto-merge (tier-1 agents never do, ADR 0001), and posting a status check and
 * protecting main, which arrive with the installer that uses them.
 */

import type { HostOperation } from "./contract.ts";
import { Failed } from "./errors.ts";
import { connect, findOpenPull, markReady, openPull, openPullBranches } from "./github.ts";
import type { Lane } from "./lane.ts";

export interface Landing {
  branch: string;
  base: string;
  title: string;
  body: string;
}

export interface HostAdapter {
  name: string;
  /** Puts the lane's pull request up for review. Throws, changing nothing more, if it cannot. */
  land(lane: Lane, landing: Landing): Promise<HostOperation[]>;
  /**
   * The head branches of the open pull requests, or undefined when the host cannot say: no host,
   * no token, no network. Undefined keeps every `landing` claim live, which is the safe reading.
   */
  openBranches(lane: Lane): Promise<ReadonlySet<string> | undefined>;
}

const none: HostAdapter = { name: "none", land: async () => [], openBranches: async () => undefined };

const github: HostAdapter = {
  name: "github",
  async land(lane, landing) {
    const gh = await connect(lane);
    const open = await findOpenPull(gh, landing.branch);
    if (!open) {
      const pr = await openPull(gh, { ...landing, draft: false });
      return [{ name: "open-pull-request", ok: true, detail: pr.url }];
    }
    if (open.draft) {
      await markReady(gh, open);
      return [{ name: "mark-ready", ok: true, detail: open.url }];
    }
    return [{ name: "mark-ready", ok: true, detail: `${open.url} was already ready for review` }];
  },
  async openBranches(lane) {
    try {
      return await openPullBranches(await connect(lane));
    } catch (e) {
      if (e instanceof Failed) return undefined;
      throw e;
    }
  },
};

export function hostAdapter(): HostAdapter {
  const name = process.env["LANES_HOST"]?.trim() || "github";
  if (name === "none") return none;
  if (name === "github") return github;
  throw new Failed("error", `unknown LANES_HOST "${name}": expected github or none`);
}
