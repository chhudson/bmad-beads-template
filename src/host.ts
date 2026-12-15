/**
 * The host adapter: the operations that touch the forge rather than git (ADR 0001). `none` skips
 * them, for the hermetic suite and plain git remotes; `github` is the default.
 *
 * Built so far: what `land` needs, opening the lane's pull request or marking it ready for review.
 * Not built: arming auto-merge (tier-1 agents never do, ADR 0001), and posting a status check,
 * listing pull requests and protecting main, which arrive with the workflow and the installer
 * that use them.
 */

import type { HostOperation } from "./contract.ts";
import { Failed } from "./errors.ts";
import { connect, findOpenPull, markReady, openPull } from "./github.ts";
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
}

const none: HostAdapter = { name: "none", land: async () => [] };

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
};

export function hostAdapter(): HostAdapter {
  const name = process.env["LANES_HOST"]?.trim() || "github";
  if (name === "none") return none;
  if (name === "github") return github;
  throw new Failed("error", `unknown LANES_HOST "${name}": expected github or none`);
}
