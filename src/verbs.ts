/**
 * The verbs of the `lanes` contract (src/contract.ts), provider "bmad-lanes": claims, readiness,
 * status and events in plain git against the shared remote, and the ticket gate CI runs.
 */

import { realpathSync } from "node:fs";
import { containers, hasInitiative, LANDED_STATUSES, next, outputFolder, resolveInitiative, status as bmadStatus, treeAt, type Row } from "./bmad.ts";
import {
  claimRef,
  fetchOrigin,
  history,
  isLive,
  MAIN,
  mainSha,
  NS,
  readAll,
  readMine,
  setMine,
  sync,
  view,
  write,
  type ClaimRecord,
  type StoredClaim,
} from "./claims.ts";
import {
  CONTRACT_VERSION,
  VERBS,
  type BlockedTicket,
  type CapabilitiesOutput,
  type Claim,
  type ClaimOutput,
  type EventsOutput,
  type GateCheck,
  type GateOutput,
  type HeartbeatOutput,
  type LandOutput,
  type LaneEvent,
  type ReadyOutput,
  type ReleaseOutput,
  type StatusOutput,
  type Ticket,
  type TicketRef,
} from "./contract.ts";
import { Failed, Refused } from "./errors.ts";
import { Git } from "./git.ts";
import { hostAdapter } from "./host.ts";
import { laneBranch, openLane, portFor, type Lane } from "./lane.ts";
import { firstLine } from "./proc.ts";

/** An agent renews every 10 minutes or more (ADR 0001); a lease of 30 leaves room for two misses. */
export const AGENT_TTL = 30 * 60;
/**
 * `heartbeat` writes a renewal only when less than this share of the lease is left: for an
 * agent's 30 minutes, at most one renewal every 10, however many callers ask (ADR 0005).
 */
const RENEW_BELOW = 2 / 3;
/** A person's claim lasts a working day. ADR 0001 leaves the length open. */
export const HUMAN_TTL = 8 * 60 * 60;
const ATTEMPTS = 8;

const iso = (ms: number): string => new Date(ms).toISOString();

function toTicket(initiative: string, r: Row): Ticket {
  return {
    initiative,
    ticket: r.ref,
    title: r.title,
    epic: r.epic,
    hitl: r.hitl,
    plan_checkpoint: r.plan_checkpoint,
    done_checkpoint: r.done_checkpoint,
  };
}

/**
 * A blocked ticket, with BMAD's `waiting_on` named by the refs the contract uses (ADR 0005). BMAD
 * writes a prerequisite in the same epic by its bare id, as the plan writes `after`; that id is
 * looked up among the rows `tickets.py next` returned, by their own `epic` and `id`. Refs into
 * other epics and epic folders are already in the contract's form; no bare id looks like either,
 * since BMAD's ids are letters and digits only.
 */
function toBlocked(initiative: string, r: Row, rows: readonly Row[]): BlockedTicket {
  const waiting_on = r.waitingOn.map((w) => rows.find((x) => x.epic === r.epic && x.id === w)?.ref ?? String(w));
  return { ...toTicket(initiative, r), waiting_on };
}

/** The next record of a claim: same ticket, lane, branch and port; one generation on. */
function successor(prev: ClaimRecord, now: number, change: Pick<ClaimRecord, "kind" | "state" | "expires" | "ttl"> & { head?: string }): ClaimRecord {
  return {
    lanes: 1,
    initiative: prev.initiative,
    ticket: prev.ticket,
    lane: prev.lane,
    branch: prev.branch,
    port: prev.port,
    human: prev.human,
    ...(prev.title === undefined ? {} : { title: prev.title }),
    generation: prev.generation + 1,
    at: iso(now),
    ...change,
  };
}

/** What the host says is open, asked only when a `landing` claim is among `claims`. */
async function openBranches(lane: Lane, claims: readonly StoredClaim[]): Promise<ReadonlySet<string> | undefined> {
  return claims.some((c) => c.state === "landing") ? hostAdapter().openBranches(lane) : undefined;
}

function lost(mine: StoredClaim, cur: StoredClaim | undefined): Refused {
  const by = cur && cur.lane !== mine.lane ? `; ${cur.lane} holds it now` : "";
  return new Refused("lost", `this lane no longer holds ${mine.initiative} ${mine.ticket}${by}`);
}

/**
 * This lane's claim, checked against the remote: missing is no-claim, moved by another lane is
 * lost. Moved by this lane is still this lane's: a lane's agent and its session's background
 * renewal can both write, and the one that read first then finds the other's commit on the ref.
 * That commit is adopted as this lane's own.
 *
 * A `landing` claim whose ticket is built on main has ended, and is no-claim too (ADR 0006). The
 * lane keeps its record, so the answer follows main: a landing reverted there is the lane's again.
 */
async function heldByMe(lane: Lane): Promise<StoredClaim> {
  const mine = await readMine(lane);
  if (!mine || mine.state === "released") throw new Refused("no-claim", "this lane holds no claim");
  await sync(lane);
  const cur = (await readAll(lane)).find((c) => c.ref === mine.ref);
  let held: StoredClaim;
  if (cur && cur.sha === mine.sha) held = mine;
  else if (cur && cur.lane === lane.id && cur.state !== "released") {
    await setMine(lane, cur.sha);
    held = cur;
  } else throw lost(mine, cur);
  if (held.state === "landing" && (await landedOnMain(lane, await mainSha(lane), [held.initiative])).has(`${held.initiative}/${held.ticket}`)) {
    throw new Refused("no-claim", `this lane's claim on ${held.initiative} ${held.ticket} has landed on origin/main, so the lane holds no claim now`);
  }
  return held;
}

/**
 * Writes the next record of this lane's claim, `next(current)`, and retries when another process
 * of the same lane moved the claim first. A claim taken by another lane is `lost`. When `next`
 * returns null nothing is written, and `written` is false.
 */
async function writeMine(
  lane: Lane,
  next: (mine: StoredClaim) => ClaimRecord | null,
): Promise<{ mine: StoredClaim; rec: ClaimRecord; written: boolean }> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const mine = await heldByMe(lane);
    const rec = next(mine);
    if (rec === null) return { mine, rec: mine, written: false };
    const sha = await write(lane, mine.ref, mine.sha, rec);
    if (sha === "rejected") continue; // moved meanwhile: heldByMe says by whom
    await setMine(lane, rec.state === "released" ? null : sha);
    return { mine, rec, written: true };
  }
  throw new Failed("error", "this lane's claim kept changing while it was being written; try again");
}

export function capabilities(): CapabilitiesOutput {
  return { ok: true, verb: "capabilities", contract: CONTRACT_VERSION, provider: "bmad-lanes", verbs: [...VERBS] };
}

export async function ready(cwd: string, opts: { initiative?: string | undefined }): Promise<ReadyOutput> {
  const lane = await openLane(cwd);
  const initiative = await resolveInitiative(lane, opts.initiative);
  await sync(lane);
  const main = await mainSha(lane);
  const plan = await next(await treeAt(lane, main), initiative);
  const now = Date.now();
  // A ticket BMAD lists as ready to start has not landed, so a claim on it is live if held, or
  // landing with its pull request open.
  const mine = (await readAll(lane)).filter((c) => c.initiative === initiative);
  const open = await openBranches(lane, mine);
  const live = new Map<string, Claim>();
  for (const c of mine) {
    const v = view(c, false, now, open);
    if (isLive(v)) live.set(c.ticket, v);
  }
  return {
    ok: true,
    verb: "ready",
    initiative,
    main,
    ready: plan.ready.filter((r) => !live.has(r.ref)).map((r) => toTicket(initiative, r)),
    claimed: plan.ready.flatMap((r) => {
      const claim = live.get(r.ref);
      return claim ? [{ ...toTicket(initiative, r), claim }] : [];
    }),
    blocked: plan.blocked.map((r) => toBlocked(initiative, r, [...plan.ready, ...plan.inProgress, ...plan.blocked, ...plan.refine])),
  };
}

export async function claim(
  cwd: string,
  ticket: string,
  opts: { ttl?: number | undefined; human: boolean; initiative?: string | undefined },
): Promise<ClaimOutput> {
  const lane = await openLane(cwd);
  if (await lane.git.out(["status", "--porcelain", "--untracked-files=no"])) {
    throw new Failed("error", "the lane has uncommitted changes: commit or stash them before claiming");
  }
  const initiative = await resolveInitiative(lane, opts.initiative);
  const ref = claimRef(initiative, ticket);
  const ttl = opts.ttl ?? (opts.human ? HUMAN_TTL : AGENT_TTL);
  const readPlan = async () => {
    await sync(lane);
    const main = await mainSha(lane);
    const plan = await next(await treeAt(lane, main), initiative);
    const row = [...plan.ready, ...plan.inProgress, ...plan.blocked, ...plan.refine].find((r) => r.ref === ticket);
    if (!row) throw new Failed("error", `there is no ticket ${ticket} in ${initiative}`);
    const isReady = plan.ready.includes(row);
    return { main, plan, row, isReady, landed: !isReady && LANDED_STATUSES.has(row.status) };
  };
  let { main, plan, row, isReady, landed } = await readPlan();
  let reread = false;

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await sync(lane);
    const all = await readAll(lane);
    const cur = all.find((c) => c.ref === ref);
    const open = cur ? await openBranches(lane, [cur]) : undefined;
    const now = Date.now();
    const v = cur ? view(cur, landed, now, open) : undefined;
    if (cur?.state === "landing" && v?.state === "expired" && !reread) {
      // Its pull request is no longer open. If it was merged after main was fetched above, main
      // now has the ticket built: read the plan again before taking the ticket over (ADR 0003).
      ({ main, plan, row, isReady, landed } = await readPlan());
      reread = true;
      attempt--;
      continue;
    }
    const renewing = cur !== undefined && v?.state === "held" && cur.lane === lane.id;
    if (isLive(v) && !renewing) throw new Refused("held", `${initiative} ${ticket} is held by ${v.lane}`, { holder: v });
    if (!isReady && !renewing) {
      const why = plan.blocked.includes(row) ? "its prerequisites have not landed" : `its status there is "${row.status}"`;
      throw new Refused("not-ready", `BMAD does not list ${ticket} as ready to start on origin/main: ${why}`);
    }
    if (row.hitl && !opts.human) {
      throw new Refused("needs-human", `${ticket} is marked hitl: a person does part of the work, so a person claims it, with --human`);
    }
    const takeover = cur && v?.state === "expired" && cur.lane !== lane.id ? { from: cur.lane, generation: cur.generation } : null;
    const taken = new Set(all.filter((c) => c.lane !== lane.id && isLive(view(c, false, now))).map((c) => c.port));
    const rec: ClaimRecord = {
      lanes: 1,
      kind: renewing ? "renew" : takeover ? "takeover" : "claim",
      state: "held",
      initiative,
      ticket,
      lane: lane.id,
      generation: (cur?.generation ?? 0) + 1,
      at: iso(now),
      expires: iso(now + ttl * 1000),
      ttl,
      branch: laneBranch(row.epic, row.ref, row.title),
      port: renewing ? cur.port : portFor(lane.id, taken),
      human: opts.human,
      title: row.title,
      ...(takeover ? { from: takeover.from } : {}),
    };
    // Where the lane starts, read before the claim is written: a fetch that fails takes nothing.
    const from = (await branchOnOrigin(lane, rec.branch, `${NS}/start`)) ?? main;
    const sha = await write(lane, ref, cur?.sha ?? null, rec);
    if (sha === "rejected") continue; // someone moved the ref first: read it again
    await setMine(lane, sha);
    await switchTo(lane, rec.branch, from);
    const claimed = view(rec, false, now);
    if (!claimed) throw new Failed("error", "a new claim has no view");
    return { ok: true, verb: "claim", claim: claimed, lane: { id: lane.id, port: rec.port }, takeover };
  }
  throw new Failed("error", `the claim on ${ticket} kept changing while this lane tried to take it; try again`);
}

interface Worktree {
  path: string;
  branch: string | null;
}

async function worktrees(lane: Lane): Promise<Worktree[]> {
  const out = await lane.git.out(["worktree", "list", "--porcelain"]);
  return out.split("\n\n").flatMap((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    return path ? [{ path, branch: /^branch (.+)$/m.exec(block)?.[1] ?? null }] : [];
  });
}

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return a === b;
  }
}

/**
 * The commit origin's copy of `branch` is at, fetched through `as`, a ref of this worktree's that
 * is removed again; undefined when origin has no such branch. Any other failure throws
 * (`fetchOrigin`): 1.2.1 read every failure as "not on origin" (#108).
 */
async function branchOnOrigin(lane: Lane, branch: string, as: string): Promise<string | undefined> {
  try {
    const got = await fetchOrigin(lane, [`+refs/heads/${branch}:${as}`]);
    return got.missing === undefined ? await lane.git.out(["rev-parse", "--verify", `${as}^{commit}`]) : undefined;
  } finally {
    await lane.git.run(["update-ref", "-d", as]);
  }
}

/**
 * Puts the lane on its claim's branch, starting from `from`: the branch on origin if a previous
 * lane pushed it, else main. A worktree of this clone that still has the branch checked out belongs
 * to a lane whose claim was just taken over; it is detached first, keeping its HEAD and its files.
 */
async function switchTo(lane: Lane, branch: string, from: string): Promise<void> {
  const head = `refs/heads/${branch}`;
  await lane.git.run(["worktree", "prune"]);
  for (const wt of await worktrees(lane)) {
    if (wt.branch === head && !samePath(wt.path, lane.top)) await new Git(wt.path).out(["checkout", "--quiet", "--detach"]);
  }
  if ((await lane.git.run(["symbolic-ref", "--quiet", "HEAD"])).stdout.trim() === head) return;
  const local = (await lane.git.run(["rev-parse", "--verify", "--quiet", head])).stdout.trim();
  const ahead = local !== "" && local !== from && (await lane.git.test(["merge-base", "--is-ancestor", from, local]));
  await lane.git.out(ahead ? ["checkout", "--quiet", branch] : ["checkout", "--quiet", "-B", branch, from]);
}

/**
 * Checks this lane's claim against the remote, and renews it only when less than two-thirds of the
 * lease is left: the lease `--ttl` asks for, else the claim's own (ADR 0005). Every caller, from an
 * agent's rule to the plugin's hook, shares that one budget. A longer `--ttl` renews at once; a
 * shorter one never shortens the claim.
 */
export async function heartbeat(cwd: string, opts: { ttl?: number | undefined }): Promise<HeartbeatOutput> {
  const lane = await openLane(cwd);
  const { rec, written } = await writeMine(lane, (mine) => {
    if (mine.state === "landing") return null; // a landing claim does not lapse: nothing to renew
    const now = Date.now();
    const ttl = opts.ttl ?? mine.ttl ?? AGENT_TTL;
    const left = mine.expires === null ? 0 : Date.parse(mine.expires) - now;
    if (left >= ttl * 1000 * RENEW_BELOW) return null; // fresh: renewing now would only spend a push
    return successor(mine, now, { kind: "renew", state: "held", expires: iso(now + ttl * 1000), ttl });
  });
  const v = view(rec, false, Date.now());
  if (!v) throw new Failed("error", "a renewed claim has no view");
  return { ok: true, verb: "heartbeat", claim: v, renewed: written, lane: { id: lane.id, port: rec.port } };
}

export async function release(cwd: string): Promise<ReleaseOutput> {
  const lane = await openLane(cwd);
  const { rec } = await writeMine(lane, (mine) => successor(mine, Date.now(), { kind: "release", state: "released", expires: null, ttl: null }));
  return { ok: true, verb: "release", released: { initiative: rec.initiative, ticket: rec.ticket, generation: rec.generation } };
}

/**
 * How a branch takes in a base that has moved on: a merge, never a rebase. A lane that has landed
 * once has pushed its branch, and `land` pushes without force, so a rebased branch's next push is a
 * non-fast-forward (#109). `land`'s advice and the gate's say it in these words.
 */
function mergeIn(base: string): string {
  return `merge it in (\`git fetch origin ${base}\`, then \`git merge origin/${base}\`)`;
}

/** Whether origin's copy of `branch` has commits this lane's HEAD lacks. */
async function originAhead(lane: Lane, branch: string): Promise<boolean> {
  const theirs = await branchOnOrigin(lane, branch, `${NS}/land/origin-branch`);
  return theirs !== undefined && !(await lane.git.test(["merge-base", "--is-ancestor", theirs, "HEAD"]));
}

/**
 * What a lane whose branch is behind main should do. If origin's copy of the branch has commits
 * the lane lacks, such as the merge of main the host's "Update branch" makes, the lane takes them
 * first: merging main locally as well would make the next push a non-fast-forward.
 */
async function behindAdvice(lane: Lane, branch: string): Promise<string> {
  const ahead = await originAhead(lane, branch);
  const merge = mergeIn(MAIN);
  return ahead
    ? `${branch} is behind main, and origin's copy of the branch has commits this lane lacks, such as a merge of main from the host's "Update branch". Take them first (\`git pull --no-rebase origin ${branch}\`), and if main is still missing, ${merge}. Then rerun the tests and land again. Nothing was pushed`
    : `${branch} is behind main, which has moved on since the branch was cut: ${merge}, rerun the tests and land again. Nothing was pushed`;
}

export async function land(cwd: string): Promise<LandOutput> {
  const host = hostAdapter();
  const lane = await openLane(cwd);
  const mine = await heldByMe(lane);
  const current = (await lane.git.run(["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
  if (current !== mine.branch) {
    throw new Failed("error", `the lane is on ${current || "a detached HEAD"}, not on its claim's branch ${mine.branch}`);
  }
  // The gate's up-to-date check, against the main heldByMe has just fetched: a branch behind main
  // would only open a pull request whose gate fails (ADR 0005).
  if (!(await lane.git.test(["merge-base", "--is-ancestor", await mainSha(lane), "HEAD"]))) {
    throw new Refused("behind", await behindAdvice(lane, mine.branch));
  }
  const pushed = await lane.git.run(["push", "--quiet", "origin", `HEAD:refs/heads/${mine.branch}`]);
  if (pushed.code !== 0) {
    const rejected = /rejected|non-fast-forward|fetch first/i.test(pushed.stderr);
    if (rejected && (await originAhead(lane, mine.branch))) {
      throw new Failed(
        "error",
        `cannot push ${mine.branch}: origin's copy of the branch has commits this lane lacks, such as a suggestion committed from the pull request's page. Take them first (\`git pull --no-rebase origin ${mine.branch}\`), rerun the tests and land again. Nothing was pushed`,
      );
    }
    const why = firstLine(pushed.stderr.replace(/^To .*\n/m, ""));
    throw new Failed(rejected ? "error" : "unreachable", `cannot push ${mine.branch}: ${why}`);
  }
  const head = await lane.git.out(["rev-parse", "HEAD"]);
  // The pull request goes up for review before the claim says so: if the host refuses, the
  // claim stays held and running land again is safe.
  const operations = await host.land(lane, {
    branch: mine.branch,
    base: MAIN,
    title: `${mine.title ?? mine.branch} (${mine.initiative} ${mine.ticket})`,
    body: `Ticket ${mine.ticket} of ${mine.initiative}, from lane ${mine.lane}.\n\nOpened by \`lanes land\`. The ticket gate checks it; the owner merges.\n`,
  });
  const { rec } = await writeMine(lane, (cur) =>
    cur.state === "landing" && cur.head === head ? null : successor(cur, Date.now(), { kind: "land", state: "landing", expires: null, ttl: null, head }),
  );
  const v = view(rec, false, Date.now());
  if (!v) throw new Failed("error", "a landing claim has no view");
  return { ok: true, verb: "land", claim: v, head, host: { adapter: host.name, operations } };
}

/**
 * The tickets whose work is on main, as `<initiative>/<ticket>`, for the initiatives given. Git
 * says whether an initiative is on main, as in the gate's `carriedTicket`: one that is not has
 * nothing landed there. For one that is, only BMAD can say, and a `tickets.py` that cannot answer
 * fails the verb: read as "nothing landed", it kept a landed claim `landing` (lanes-todo, 1.0.3).
 */
async function landedOnMain(lane: Lane, main: string, initiatives: Iterable<string>): Promise<Set<string>> {
  const landed = new Set<string>();
  const wanted = [];
  for (const initiative of new Set(initiatives)) if (await hasInitiative(lane, main, initiative)) wanted.push(initiative);
  if (wanted.length === 0) return landed;
  const tree = await treeAt(lane, main);
  for (const initiative of wanted) {
    let tickets;
    try {
      tickets = (await bmadStatus(tree, initiative)).tickets;
    } catch (e) {
      if (!(e instanceof Failed)) throw e;
      throw new Failed(e.reason, `cannot tell which tickets of ${initiative} have landed on origin/${MAIN}: ${e.message}`);
    }
    for (const t of tickets) if (LANDED_STATUSES.has(t.status)) landed.add(`${initiative}/${t.ref}`);
  }
  return landed;
}

export async function status(cwd: string): Promise<StatusOutput> {
  const lane = await openLane(cwd);
  await sync(lane);
  const main = await mainSha(lane);
  const all = (await readAll(lane)).filter((c) => c.state !== "released");
  const landed = await landedOnMain(lane, main, all.map((c) => c.initiative));
  const open = await openBranches(lane, all);
  const now = Date.now();
  const claims = all
    .flatMap((c) => view(c, landed.has(`${c.initiative}/${c.ticket}`), now, open) ?? [])
    .sort((a, b) => `${a.initiative}/${a.ticket}`.localeCompare(`${b.initiative}/${b.ticket}`));
  return { ok: true, verb: "status", claims };
}

export async function events(cwd: string): Promise<EventsOutput> {
  const lane = await openLane(cwd);
  await sync(lane);
  const tips = (await readAll(lane)).map((c) => c.sha);
  const out: LaneEvent[] = (await history(lane, tips)).map((r) => ({
    initiative: r.initiative,
    ticket: r.ticket,
    at: r.at,
    kind: r.kind,
    lane: r.lane,
    generation: r.generation,
    ...(r.kind === "takeover" && r.from ? { from: r.from } : {}),
  }));
  out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.ticket.localeCompare(b.ticket) || a.generation - b.generation);
  return { ok: true, verb: "events", events: out };
}

/** The gate runs in a checkout of the branch it judges, so its uv ignores config found there. */
const ISOLATED = { isolated: true } as const;

/**
 * The ticket a branch with no claim carries: one whose status it changes from the fork point.
 * BMAD's code comes from the base throughout. A plan that cannot be read fails the gate: the
 * error is not taken to mean "no ticket".
 */
async function carriedTicket(lane: Lane, base: string, from: string, head: string): Promise<TicketRef | null> {
  const folder = await outputFolder(lane, base);
  const before = new Set(await containers(lane, from, folder));
  for (const initiative of await containers(lane, head, folder)) {
    const was = before.has(initiative)
      ? new Map((await bmadStatus(await treeAt(lane, from, base), initiative, ISOLATED)).tickets.map((t) => [t.ref, t.status]))
      : new Map<string, string>();
    for (const t of (await bmadStatus(await treeAt(lane, head, base), initiative, ISOLATED)).tickets) {
      if (t.status && t.status !== was.get(t.ref)) return { initiative, ticket: t.ref };
    }
  }
  return null;
}

export async function gate(cwd: string, opts: { branch: string; base?: string | undefined }): Promise<GateOutput> {
  const lane = await openLane(cwd);
  const baseName = opts.base ?? MAIN;
  await sync(lane, [`+refs/heads/${baseName}:${NS}/gate/base`, `+refs/heads/${opts.branch}:${NS}/gate/head`]);
  const base = await lane.git.out(["rev-parse", `${NS}/gate/base`]);
  const head = await lane.git.out(["rev-parse", `${NS}/gate/head`]);
  const all = await readAll(lane);
  const now = Date.now();

  const byBranch = all
    .filter((c) => c.branch === opts.branch && c.state !== "released")
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const forkPoint = await lane.git.out(["merge-base", base, head]);
  const ticket: TicketRef | null = byBranch
    ? { initiative: byBranch.initiative, ticket: byBranch.ticket }
    : await carriedTicket(lane, base, forkPoint, head);

  const checks: GateCheck[] = [];
  if (ticket) {
    const { initiative } = ticket;
    const c = all.find((x) => x.ref === claimRef(initiative, ticket.ticket));
    const v = c ? view(c, false, now) : undefined;
    const holds = isLive(v) && v.branch === opts.branch;
    checks.push({
      name: "claim-held",
      ok: holds,
      detail: holds ? `${v.state} by ${v.lane}` : v ? `the claim is ${v.state}, by ${v.lane}` : "nobody claimed this ticket",
    });

    const onBase = await next(await treeAt(lane, base), initiative, ISOLATED);
    const row = [...onBase.ready, ...onBase.inProgress, ...onBase.blocked, ...onBase.refine].find((r) => r.ref === ticket.ticket);
    const waits = !row || onBase.blocked.includes(row);
    checks.push({
      name: "prerequisites-landed",
      ok: !waits,
      detail: !row ? `${ticket.ticket} is not in the plan on ${baseName}` : waits ? `it waits on its prerequisites on ${baseName}` : "all landed",
    });

    const onHead = (await bmadStatus(await treeAt(lane, head, base), initiative, ISOLATED)).tickets.find((t) => t.ref === ticket.ticket);
    const st = onHead?.status ?? "";
    checks.push({ name: "status-built", ok: LANDED_STATUSES.has(st), detail: `its status on the branch is "${st}"` });
  }
  const upToDate = await lane.git.test(["merge-base", "--is-ancestor", base, head]);
  checks.push({
    name: "up-to-date",
    ok: upToDate,
    detail: upToDate ? `contains ${baseName}` : `${baseName} has moved on: ${mergeIn(baseName)}, rerun the tests and land again`,
  });

  if (checks.every((x) => x.ok)) return { ok: true, verb: "gate", ticket, checks };
  const failing = checks.filter((x) => !x.ok).map((x) => x.name);
  throw new Refused("gate", `the ticket gate fails: ${failing.join(", ")}`, { checks });
}
