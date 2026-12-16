/**
 * `bmad-lanes protect`: require pull requests and the ticket gate on main (ADR 0001, "Landing and
 * review"), as a ruleset on the host.
 *
 * It refuses until the gate's workflow is on origin/main. A required check that no workflow on a
 * branch reports stays "expected" for ever, so protecting main first would block every pull
 * request that does not carry the workflow itself.
 */

import { MAIN, mainSha, sync } from "./claims.ts";
import type { HostOperation } from "./contract.ts";
import { Failed } from "./errors.ts";
import { GITHUB_ACTIONS_APP_ID } from "./github.ts";
import { hostAdapter } from "./host.ts";
import { WORKFLOW } from "./install.ts";
import { openLane, type Lane } from "./lane.ts";
import { VERSION } from "./package-info.ts";
import { repeatable, requireArgs, testChecks } from "./workflows.ts";

/** The gate's job name in the workflow, which is the check's name. */
export const GATE_CHECK = "ticket gate";

export interface ProtectResult {
  ok: true;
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
async function onlyTheGate(lane: Lane, main: string): Promise<string> {
  const { found, checks } = testChecks(await workflowsAt(lane, main));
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
  const checks = [GATE_CHECK, ...opts.checks.filter((c) => c !== GATE_CHECK)];
  // The gate must come from its workflow job. Anyone who can push can post a commit status named
  // "ticket gate" through the API; bound to the Actions app, such a status does not count. The
  // project's own checks may come from any CI, so they stay unbound.
  const operations = await hostAdapter().protectMain(lane, {
    checks: checks.map((context) => (context === GATE_CHECK ? { context, appId: GITHUB_ACTIONS_APP_ID } : { context })),
  });
  const notes = checks.length === 1 ? [await onlyTheGate(lane, main)] : [];
  return { ok: true, checks, operations, notes };
}
