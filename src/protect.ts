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
import { openLane } from "./lane.ts";

/** The gate's job name in the workflow, which is the check's name. */
export const GATE_CHECK = "ticket gate";

export interface ProtectResult {
  ok: true;
  checks: string[];
  operations: HostOperation[];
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
  return { ok: true, checks, operations };
}
