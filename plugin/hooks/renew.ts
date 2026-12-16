/**
 * PostToolUse, run in the background: ask lanes to renew this lane's claim at most once every 10
 * minutes while Claude works, or 5 after an answer that the claim was fresh (`markAsked`). An
 * agent's claim lapses after 30 minutes without a renewal (ADR 0002). `heartbeat` itself decides
 * whether a renewal is due, since each is a push (ADR 0005). Silent unless the claim turns out to be
 * lost; then the reply's additionalContext reaches Claude on its next turn.
 *
 * A lock file keeps two tool calls in one lane from renewing at once. lanes copes with that
 * anyway, but each renewal is a push against the host's push budget.
 */

import { open, rm, stat } from "node:fs/promises";
import { lanes, lanesWorktree, markAsked, readInput, renewedMark, renewEveryMs } from "./lib.ts";

const EVERY_MS = renewEveryMs();
const STALE_LOCK_MS = 120_000;

async function ageMs(path: string): Promise<number> {
  try {
    return Date.now() - (await stat(path)).mtimeMs;
  } catch {
    return Infinity;
  }
}

const input = await readInput();
const wt = await lanesWorktree(input.cwd ?? process.cwd());
if (wt && (await ageMs(renewedMark(wt))) >= EVERY_MS) {
  const lock = `${renewedMark(wt)}.lock`;
  if ((await ageMs(lock)) >= STALE_LOCK_MS) await rm(lock, { force: true });
  let mine = false;
  try {
    await (await open(lock, "wx")).close();
    mine = true;
  } catch {
    // another tool call of this lane is renewing
  }
  if (mine) {
    try {
      const reply = await lanes(wt.top, ["heartbeat"], 60_000);
      if (reply.code === 0 || reply.json?.["reason"] === "no-claim") await markAsked(wt, reply);
      if (reply.json?.["reason"] === "lost") {
        const out = {
          hookSpecificOutput: {
            hookEventName: "PostToolUse",
            additionalContext: "bmad-lanes: this lane's claim is gone: another lane holds the ticket now, or it was released. Stop work on that ticket, and do not land it.",
          },
        };
        process.stdout.write(`${JSON.stringify(out)}\n`);
      }
    } finally {
      await rm(lock, { force: true });
    }
  }
}
