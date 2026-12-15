/** Small views over contract outputs, so assertions read as the objectives do. */

import type { Claim, GateCheck, LaneEvent, StatusOutput, Ticket } from "../../src/contract.ts";
import { sleep } from "./proc.ts";

/** Ticket refs, sorted. */
export function refsOf(rows: readonly Ticket[]): string[] {
  return rows.map((r) => r.ticket).sort();
}

/** The names of the failing gate checks, sorted. */
export function failing(checks: readonly GateCheck[] | undefined): string[] {
  return (checks ?? []).filter((c) => !c.ok).map((c) => c.name).sort();
}

/** Claims that keep a ticket from anyone else: held, or landing. */
export function live(status: StatusOutput): Claim[] {
  return status.claims.filter((c) => c.state === "held" || c.state === "landing");
}

export function claimOf(status: StatusOutput, ticket: string): Claim | undefined {
  return status.claims.find((c) => c.ticket === ticket);
}

/** A claim as every observer must agree on it. */
export function claimKey(c: Claim): string {
  return `${c.initiative}/${c.ticket} ${c.lane} ${c.state} g${c.generation} ${c.branch}`;
}

/** One ticket's events in log order, with each run of renewals collapsed to one. */
export function storyOf(events: readonly LaneEvent[], ticket: string): string[] {
  const story: string[] = [];
  for (const e of events.filter((x) => x.ticket === ticket)) {
    const line = e.kind === "takeover" ? `takeover ${short(e.lane)} from ${short(e.from ?? "?")}` : `${e.kind} ${short(e.lane)}`;
    if (story.at(-1) !== line || e.kind !== "renew") story.push(line);
  }
  return story;
}

/** The worktree part of a lane id: `agent-a` for `me@host/agent-a`. */
export function short(lane: string): string {
  return lane.slice(lane.lastIndexOf("/") + 1);
}

/** Sleeps until `epochMs`, if it is still ahead. */
export async function until(epochMs: number): Promise<void> {
  const wait = epochMs - Date.now();
  if (wait > 0) await sleep(wait);
}
