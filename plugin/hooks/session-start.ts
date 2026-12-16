/**
 * SessionStart: in a bmad-lanes project, renew this lane's claim if it is due (ADR 0005) and tell
 * Claude where it stands: the ticket it holds, or that it holds none, or that another lane took it
 * over. Its plain stdout is added to Claude's context. Outside a bmad-lanes project it prints nothing. It names only the
 * claim fields this checkout confirms (lib.ts, `confirmed`); every other word is fixed text.
 */

import { checked, confirmed, lanes, lanesWorktree, markAsked, readInput } from "./lib.ts";

const input = await readInput();
const wt = await lanesWorktree(input.cwd ?? process.cwd());
if (wt) {
  const reply = await lanes(wt.top, ["heartbeat"], 25_000);
  const claim = checked(reply);
  const reason = reply.json?.["reason"];
  const lines: string[] = [];
  if (reply.code === 0 && reply.json?.["claim"] && !claim) {
    lines.push("bmad-lanes: this worktree holds a claim whose fields are not shaped as lanes writes them, so they are not repeated here. Run `.lanes/lanes status`, and check the claim before building.");
  } else if (reply.code === 0 && claim) {
    await markAsked(wt, reply).catch(() => undefined);
    const c = await confirmed(claim, wt);
    const what = c.ticket ? `ticket ${c.ticket}${c.initiative ? ` of ${c.initiative}` : ""}` : "a ticket whose name this checkout does not confirm (see `.lanes/lanes status`)";
    const where = c.branch ? ` on branch ${c.branch}` : ", on a branch other than the one checked out here (see `.lanes/lanes status`)";
    const until = claim.state === "landing" ? "its pull request waits for review" : `the claim runs to ${claim.expires ?? "?"}`;
    const renewal =
      reply.json?.["renewed"] === true
        ? "The claim was renewed at session start, and the lanes plugin renews it while you work."
        : "The lanes plugin renews the claim while you work.";
    lines.push(
      `bmad-lanes: this worktree's lane holds ${what}${where}; ${until}. ${renewal}`,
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
      "bmad-lanes: this worktree's claim is gone: another lane holds the ticket now, or it was released.",
      "Stop work on that ticket, and do not land it. `.lanes/lanes ready` lists tickets you can start.",
    );
  } else {
    lines.push("bmad-lanes: could not check this lane's claim. Run `.lanes/lanes status` before building.");
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}
