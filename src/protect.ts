/**
 * `bmad-lanes protect`: require pull requests and the ticket gate on main (ADR 0001, "Landing and
 * review"), as a ruleset on the host.
 *
 * It refuses until the gate's workflow is on origin/main. A required check that no workflow on a
 * branch reports stays "expected" for ever, so protecting main first would block every pull
 * request that does not carry the workflow itself.
 *
 * Each required check that a job of a workflow on origin/main reports is bound to the GitHub
 * Actions app, so that a commit status posted under its name does not satisfy it. A check no such
 * job reports may come from any CI, and stays unbound. A binding the ruleset already has, such as
 * one the owner made in GitHub's settings, is kept; only the gate's is set every time.
 *
 * A rerun keeps every check main already requires and adds the ones it names (#110). It never
 * drops one: that is done in GitHub's settings, and the run's notes say so.
 */

import { MAIN, mainSha, sync } from "./claims.ts";
import type { HostOperation } from "./contract.ts";
import { Failed } from "./errors.ts";
import { GITHUB_ACTIONS_APP_ID, RULESET_NAME } from "./github.ts";
import { hostAdapter } from "./host.ts";
import { WORKFLOW } from "./install.ts";
import { openLane, type Lane } from "./lane.ts";
import { VERSION } from "./package-info.ts";
import { repeatable, requireArgs, testChecks } from "./workflows.ts";

/** The gate's job name in the workflow, which is the check's name. */
export const GATE_CHECK = "ticket gate";

export interface ProtectResult {
  ok: true;
  /** The checks main requires after the run: the gate, those it already required, those named. */
  checks: string[];
  operations: HostOperation[];
  /** Warnings: chiefly, that nothing would check the project's code before a merge (ADR 0006). */
  notes: string[];
}

/** The text of every workflow on `main` but the gate's. */
async function workflowsAt(lane: Lane, main: string): Promise<string[]> {
  const dir = WORKFLOW.slice(0, WORKFLOW.lastIndexOf("/"));
  const listed = await lane.git.run(["ls-tree", "--name-only", main, "--", `${dir}/`]);
  const paths = listed.stdout.split("\n").filter((p) => /\.ya?ml$/.test(p) && p !== WORKFLOW);
  return Promise.all(paths.map(async (p) => (await lane.git.run(["show", `${main}:${p}`])).stdout));
}

/** What to say when only the gate would be required: the checks the workflows on main could add. */
function onlyTheGate({ found, checks }: { found: boolean; checks: string[] }): string {
  const options = checks.filter((c) => c !== GATE_CHECK);
  if (!found || options.length === 0) {
    return `only the ticket gate will be required, and no workflow on origin/${MAIN} runs on pull_request: nothing checks this project's code before a merge. Add a workflow that runs the tests on pull_request and on push to main (the bmad-lanes README, "Setting up a project"), then run protect again with --require-check <its check>`;
  }
  // Job names are repository content: only plain ones are repeated (workflows.ts, `repeatable`).
  const shown = options.filter(repeatable);
  const left = options.length - shown.length;
  const unnamed = `${left} ${left === 1 ? "check whose name is" : "checks whose names are"} not repeated here, being more than letters, digits and plain punctuation`;
  if (shown.length === 0) {
    return `only the ticket gate will be required. Workflows on origin/${MAIN} report ${unnamed}; read them in .github/workflows/ and require one with --require-check <its name>`;
  }
  return `only the ticket gate will be required. Workflows on origin/${MAIN} report these checks on pull requests: ${shown.map((c) => `"${c}"`).join(", ")}${left > 0 ? `, and ${left} more ${left === 1 ? "whose name is" : "whose names are"} not repeated here` : ""}. To require them as well: npx bmad-lanes@${VERSION} protect ${requireArgs(shown)}`;
}

/** What to say about checks main went on requiring though this run did not name them. */
function keptNote(kept: readonly string[]): string {
  // The names come from the ruleset, which an admin can edit by hand: only plain ones are repeated.
  const shown = kept.filter(repeatable);
  const left = kept.length - shown.length;
  const named = shown.map((c) => `"${c}"`).join(", ");
  const others = `${left} ${left === 1 ? "check whose name is" : "checks whose names are"} not repeated here`;
  const which = shown.length === 0 ? others : left > 0 ? `${named}, and ${others}` : named;
  return `kept the checks main already required: ${which}. protect never drops a required check; to drop one, remove it from the ruleset "${RULESET_NAME}" in GitHub's settings`;
}

export async function protect(cwd: string, opts: { checks: string[] }): Promise<ProtectResult> {
  const lane = await openLane(cwd);
  await sync(lane);
  const main = await mainSha(lane);
  const onMain = await lane.git.run(["show", `${main}:${WORKFLOW}`]);
  if (onMain.code !== 0) {
    throw new Failed(
      "error",
      `${WORKFLOW} is not on origin/${MAIN} yet: commit it, push it and merge it first. Requiring its check before then would block every pull request.`,
    );
  }
  if (!onMain.stdout.includes(`name: ${GATE_CHECK}`)) {
    throw new Failed("error", `${WORKFLOW} on origin/${MAIN} has no job named "${GATE_CHECK}"; run bmad-lanes update and merge it first`);
  }
  const checks = [...new Set([GATE_CHECK, ...opts.checks])];
  const jobs = testChecks(await workflowsAt(lane, main));
  // The gate must come from its workflow job. Anyone who can push can post a commit status named
  // "ticket gate" through the API; bound to the Actions app, such a status does not count. The
  // project's own checks are bound too when a workflow job on main reports them; a check from
  // another CI stays unbound. A binding the ruleset has is kept, except on the gate.
  const { operations, checks: required } = await hostAdapter().protectMain(lane, {
    checks: checks.map((context) =>
      context === GATE_CHECK
        ? { context, appId: GITHUB_ACTIONS_APP_ID, rebind: true }
        : jobs.checks.includes(context)
          ? { context, appId: GITHUB_ACTIONS_APP_ID }
          : { context },
    ),
  });
  const kept = required.filter((c) => !checks.includes(c));
  const notes = [...(required.length === 1 ? [onlyTheGate(jobs)] : []), ...(kept.length > 0 ? [keptNote(kept)] : [])];
  return { ok: true, checks: required, operations, notes };
}
