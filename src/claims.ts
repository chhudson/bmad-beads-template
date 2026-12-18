/**
 * Claims as refs on the shared remote (ADR 0001, "Claims").
 *
 * `refs/claims/<initiative>/<ticket>` points at a commit with an empty tree whose message holds
 * one JSON record. Every change (claim, renew, takeover, release, land) is a new commit whose
 * parent is the previous one, pushed with an explicit lease, so the remote refuses it if anyone
 * else moved the ref first. The ref's history is the claim's event log.
 *
 * Reads fetch the claim refs into this worktree's own namespace (`refs/worktree/lanes/…`), so
 * lanes sharing a clone never contend for a local ref lock. `refs/worktree/lanes/mine` points at
 * the last claim commit this worktree wrote: it is how a lane knows what it holds, and whether
 * someone has since taken it.
 */

import type { Claim, ClaimState, EventKind } from "./contract.ts";
import { Failed } from "./errors.ts";
import type { Lane } from "./lane.ts";
import { firstLine } from "./proc.ts";

export const MAIN = "main";
export const NS = "refs/worktree/lanes";
export const MINE = `${NS}/mine`;
const LOCAL_MAIN = `${NS}/main`;
const LOCAL_CLAIMS = `${NS}/claims/`;

/** What a claim commit records. */
export interface ClaimRecord {
  lanes: 1;
  kind: EventKind;
  state: "held" | "landing" | "released";
  initiative: string;
  ticket: string;
  lane: string;
  generation: number;
  at: string;
  expires: string | null;
  ttl: number | null;
  branch: string;
  port: number;
  human: boolean;
  /** The ticket's title when it was claimed; absent in records written before it was kept. */
  title?: string;
  from?: string;
  head?: string;
}

export interface StoredClaim extends ClaimRecord {
  sha: string;
  ref: string;
}

export function claimRef(initiative: string, ticket: string): string {
  return `refs/claims/${initiative}/${ticket}`;
}

/** How often `sync` fetches again when another call in this worktree moved the same refs first. */
const SYNC_ATTEMPTS = 6;

/** git's words when a ref changed between reading it and locking it, or another process holds its lock. */
const LOCAL_LOCK = /cannot lock ref '[^']+'/i;

/**
 * Fetches `refspecs` from origin, and nothing else. Returns git's words when origin lacks a ref the
 * refspecs name, which a caller may take to mean "not on origin"; any other failure throws, so it
 * is never read that way (#108). A remote that cannot be reached is `unreachable`.
 *
 * `--refmap=` keeps the fetch to those refspecs: without it, git also moves the clone's
 * `refs/remotes/origin/*` for each branch fetched, which every worktree of the clone shares, so
 * lanes would contend for their locks and move a person's `origin/main` under them. Calls in one
 * worktree still share its refs (an agent's heartbeat and its session's hook): when another fetch
 * moved them first, git refuses the update, and this fetches again, which finds them current.
 */
export async function fetchOrigin(lane: Lane, refspecs: readonly string[], opts: { prune?: boolean } = {}): Promise<{ missing?: string }> {
  const args = [
    "fetch",
    "--quiet",
    "--no-tags",
    ...(opts.prune ? ["--prune"] : []),
    "--no-write-fetch-head",
    "--no-auto-maintenance",
    "--refmap=",
    "origin",
    ...refspecs,
  ];
  for (let attempt = 1; ; attempt++) {
    const r = await lane.git.run(args);
    if (r.code === 0) return {};
    if (/couldn't find remote ref/i.test(r.stderr)) return { missing: firstLine(r.stderr) };
    if (!LOCAL_LOCK.test(r.stderr)) throw new Failed("unreachable", `cannot reach origin: ${firstLine(r.stderr)}`);
    if (attempt === SYNC_ATTEMPTS) {
      throw new Failed("error", `another git command in this worktree kept its refs locked through ${SYNC_ATTEMPTS} fetches: ${firstLine(r.stderr)}`);
    }
    await new Promise((done) => setTimeout(done, 25 * 2 ** attempt + Math.random() * 50));
  }
}

/**
 * Fetches origin's main and every claim ref into this worktree's namespace, plus any `extra`
 * refspecs (`fetchOrigin`). A remote that cannot be reached is a failure of the verb: claims fail
 * closed. So is a ref origin lacks.
 */
export async function sync(lane: Lane, extra: string[] = []): Promise<void> {
  const got = await fetchOrigin(lane, [`+refs/heads/${MAIN}:${LOCAL_MAIN}`, `+refs/claims/*:${LOCAL_CLAIMS}*`, ...extra], { prune: true });
  if (got.missing !== undefined) throw new Failed("error", got.missing);
}

export async function mainSha(lane: Lane): Promise<string> {
  return lane.git.out(["rev-parse", "--verify", `${LOCAL_MAIN}^{commit}`]);
}

function parse(sha: string, message: string): ClaimRecord {
  const body = message.slice(message.indexOf("\n\n") + 2);
  try {
    const rec = JSON.parse(body) as ClaimRecord;
    if (rec.lanes !== 1) throw new Error(`unknown claim record version ${String(rec.lanes)}`);
    return rec;
  } catch (e) {
    throw new Failed("error", `claim commit ${sha.slice(0, 12)} has no readable record: ${(e as Error).message}`);
  }
}

/** Claim records for commits, read in one git call; with `walk`, each one's history too. */
async function records(lane: Lane, shas: string[], walk: boolean): Promise<Array<ClaimRecord & { sha: string }>> {
  if (shas.length === 0) return [];
  const args = ["log", "--format=%H%x00%B%x1e", ...(walk ? ["--reverse"] : ["--no-walk=unsorted"]), ...shas];
  const out = await lane.git.out(args);
  return out
    .split("\x1e")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const nul = entry.indexOf("\x00");
      const sha = entry.slice(0, nul);
      return { ...parse(sha, entry.slice(nul + 1)), sha };
    });
}

/** The current record of every claim ref, as last fetched. Released claims included. */
export async function readAll(lane: Lane): Promise<StoredClaim[]> {
  const out = await lane.git.out(["for-each-ref", "--format=%(objectname) %(refname)", LOCAL_CLAIMS]);
  const tips = out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", local = ""] = line.split(" ");
      return { sha, ref: `refs/claims/${local.slice(LOCAL_CLAIMS.length)}` };
    });
  const recs = await records(lane, tips.map((t) => t.sha), false);
  const bySha = new Map(recs.map((r) => [r.sha, r]));
  return tips.flatMap((t) => {
    const r = bySha.get(t.sha);
    return r ? [{ ...r, ref: t.ref }] : [];
  });
}

/** Every record in the history of the given claim tips, oldest first. */
export async function history(lane: Lane, tips: string[]): Promise<Array<ClaimRecord & { sha: string }>> {
  return records(lane, tips, true);
}

export async function readMine(lane: Lane): Promise<StoredClaim | undefined> {
  const r = await lane.git.run(["rev-parse", "--verify", "--quiet", `${MINE}^{commit}`]);
  const sha = r.stdout.trim();
  if (r.code !== 0 || !sha) return undefined;
  const [rec] = await records(lane, [sha], false);
  return rec ? { ...rec, ref: claimRef(rec.initiative, rec.ticket) } : undefined;
}

let emptyTree: string | undefined;

/**
 * Writes `rec` as the next commit of `ref`, if the ref is still at `expected` (null: it must not
 * exist). Returns the new commit, or "rejected" when the lease no longer holds.
 */
export async function write(lane: Lane, ref: string, expected: string | null, rec: ClaimRecord): Promise<string | "rejected"> {
  emptyTree ??= await lane.git.out(["mktree"], { input: "" });
  const message = `${rec.kind} ${rec.initiative}/${rec.ticket} by ${rec.lane}\n\n${JSON.stringify(rec)}\n`;
  const who = { name: rec.lane, email: "lanes@bmad-lanes.invalid" };
  const sha = await lane.git.out(["commit-tree", "--no-gpg-sign", emptyTree, ...(expected ? ["-p", expected] : []), "-m", message], {
    env: {
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
    },
  });
  const r = await lane.git.run([
    "push",
    "--porcelain",
    "--no-verify",
    `--force-with-lease=${ref}:${expected ?? ""}`,
    "origin",
    `${sha}:${ref}`,
  ]);
  if (r.code === 0) {
    await lane.git.out(["update-ref", `${LOCAL_CLAIMS}${ref.slice("refs/claims/".length)}`, sha]);
    return sha;
  }
  // `git push --porcelain` flags a refused ref with "!". Anything else means the push did not happen.
  if (r.stdout.split("\n").some((l) => l.startsWith("!") && l.includes(`:${ref}`))) return "rejected";
  throw new Failed("unreachable", `cannot push the claim to origin: ${firstLine(r.stderr) || firstLine(r.stdout)}`);
}

export async function setMine(lane: Lane, sha: string | null): Promise<void> {
  if (sha) await lane.git.out(["update-ref", MINE, sha]);
  else await lane.git.run(["update-ref", "-d", MINE]);
}

/**
 * How a stored claim reads now. `landed`: its ticket's work is on main. `openBranches`: the head
 * branches of the host's open pull requests, when the host can say; a `landing` claim whose branch
 * has none has expired (ADR 0003). Released claims have no view.
 */
export function view(c: ClaimRecord, landed: boolean, now: number, openBranches?: ReadonlySet<string>): Claim | undefined {
  if (c.state === "released") return undefined;
  let state: ClaimState;
  if (landed) state = "landed";
  else if (c.state === "landing") state = openBranches && !openBranches.has(c.branch) ? "expired" : "landing";
  else state = c.expires !== null && Date.parse(c.expires) <= now ? "expired" : "held";
  return {
    initiative: c.initiative,
    ticket: c.ticket,
    lane: c.lane,
    state,
    generation: c.generation,
    expires: state === "held" || state === "expired" ? c.expires : null,
    branch: c.branch,
    human: c.human,
  };
}

export function isLive(c: Claim | undefined): c is Claim {
  return c !== undefined && (c.state === "held" || c.state === "landing");
}
