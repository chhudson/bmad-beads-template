/**
 * The host adapter: the operations that touch the forge rather than git (ADR 0001). `none` skips
 * them, for the hermetic suite and plain git remotes; `github` is the default.
 *
 * Built so far: opening the lane's pull request or marking it ready for review (`land`), and
 * listing the open pull requests, which decides whether a `landing` claim still lives (ADR 0003).
 * Protecting main is a ruleset, set by `bmad-lanes protect`. Not built: arming auto-merge (tier-1
 * agents never do, ADR 0001), and posting a status check, which nothing needs yet: the gate's own
 * job reports one.
 */

import type { HostOperation } from "./contract.ts";
import { Failed } from "./errors.ts";
import { connect, findOpenPull, GitHubError, markReady, openPull, openPullBranches, putMainRuleset, type MainRules } from "./github.ts";
import type { Lane } from "./lane.ts";

/**
 * What a 403 from the rulesets API means for a project. GitHub's docs: "Rulesets are available in
 * public repositories with GitHub Free and GitHub Free for organizations, and in public and private
 * repositories with GitHub Pro, GitHub Team, and GitHub Enterprise Cloud."
 */
const REFUSED_403 =
  "GitHub did not let bmad-lanes protect main. A ruleset needs admin rights on the repository, and a private repository needs GitHub Pro, Team or Enterprise Cloud; on GitHub Free, rulesets work on public repositories only. Until main is protected, the ticket gate still runs on every pull request, but a failing gate does not block a merge.";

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
  /**
   * Protects main with the rules ADR 0001 sets, keeping every check main already requires and
   * adding the ones `rules` names. Returns what it did and the checks main now requires. Throws if
   * the host refuses.
   */
  protectMain(lane: Lane, rules: MainRules): Promise<{ operations: HostOperation[]; checks: string[] }>;
}

const none: HostAdapter = {
  name: "none",
  land: async () => [],
  openBranches: async () => undefined,
  protectMain: async () => {
    throw new Failed("error", "LANES_HOST=none has no host to protect main on");
  },
};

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
  async protectMain(lane, rules) {
    let saved;
    try {
      saved = await putMainRuleset(await connect(lane), rules);
    } catch (e) {
      // On GitHub Free a private repository gets "403 Upgrade to GitHub Pro or make this repository
      // public" already at the list call (release checklist step 12); missing admin rights is a
      // 403 too. Say what both mean for the project, keeping GitHub's words.
      if (e instanceof GitHubError && e.status === 403) throw new Failed("error", `${e.message.replace(/\.?\s*$/, ".")} ${REFUSED_403}`);
      throw e;
    }
    return { operations: [{ name: saved.created ? "create-ruleset" : "update-ruleset", ok: true, detail: saved.url }], checks: saved.checks };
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
