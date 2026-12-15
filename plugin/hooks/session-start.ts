/**
 * SessionStart: in a bmad-lanes project, renew this lane's claim and tell Claude where it stands:
 * the ticket it holds, or that it holds none, or that another lane took it over. Its plain stdout
 * is added to Claude's context. Outside a bmad-lanes project it prints nothing.
 */

import { writeFile } from "node:fs/promises";
import { claimOf, lanes, lanesWorktree, readInput, renewedMark } from "./lib.ts";

const input = await readInput();
const wt = await lanesWorktree(input.cwd ?? process.cwd());
if (wt) {
  const reply = await lanes(wt.top, ["heartbeat"], 25_000);
  const claim = claimOf(reply);
  const reason = reply.json?.["reason"];
  const lines: string[] = [];
  if (reply.code === 0 && claim) {
    await writeFile(renewedMark(wt), new Date().toISOString()).catch(() => undefined);
    const until = claim.state === "landing" ? "its pull request waits for review" : `the claim runs to ${claim.expires ?? "?"}`;
    lines.push(
      `bmad-lanes: this worktree is lane ${claim.lane}, holding ticket ${claim.ticket} of ${claim.initiative} on branch ${claim.branch}; ${until}. The claim was renewed at session start, and the lanes plugin renews it while you work.`,
      claim.state === "landing"
        ? "The ticket is landing: if review asks for changes, commit them on this branch and run `.lanes/lanes land` again."
        : "Work only on this ticket. When the story is built and committed, run `.lanes/lanes land`. Never merge the pull request.",
    );
  } else if (reason === "no-claim") {
    lines.push(
      "bmad-lanes: this project builds in parallel lanes (AGENTS.md, section Lanes), and this worktree holds no ticket.",
      wt.linked
        ? "`.lanes/lanes ready` lists the tickets ready to start; `.lanes/lanes claim <ticket>` takes one."
        : "This is the main checkout. Build in a lane: `npx bmad-lanes lane <name>` makes one, then start a session there.",
    );
  } else if (reason === "lost") {
    lines.push(
      `bmad-lanes: this worktree's claim is gone: ${String(reply.json?.["message"] ?? "another lane holds the ticket now")}.`,
      "Stop work on that ticket, and do not land it. `.lanes/lanes ready` lists tickets you can start.",
    );
  } else {
    const why = typeof reply.json?.["message"] === "string" ? reply.json["message"] : "no answer from .lanes/lanes";
    lines.push(`bmad-lanes: could not check this lane's claim (${why}). Run \`.lanes/lanes status\` before building.`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}
