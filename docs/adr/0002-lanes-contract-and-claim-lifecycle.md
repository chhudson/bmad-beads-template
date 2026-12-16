# ADR 0002: the lanes contract and the claim lifecycle, as built

- Status: accepted (2026-12-15); amended by [ADR 0003](0003-landing-claims-end-with-their-pull-request.md), [ADR 0005](0005-heartbeat-rations-renewals-land-refuses-behind.md) and [ADR 0006](0006-tests-required-test-first-landed-claim-ends.md)
- Amends: ADR 0001, sections "Claims", "Readiness", "The lanes command and its contract" and "Landing and review"
- Evidence: the acceptance suite in `test/` (commits 83c614a and 2ed9590) and the `lanes` command that passes it (ccec694 and 2d266f5), on branch `v1`. Suite at 2d266f5: 27 pass, 0 fail, 2 todo.

## Context

ADR 0001 fixed the architecture and named the contract's verbs, but left the contract's shapes to the acceptance suite. Writing that suite and then the command (#87, plan steps 3 and 4) forced decisions the ADR did not make, and one that differs from its text. An automated security review of the first implementation then found that the ticket gate ran code from the branch it was judging. This ADR records all of them. `src/contract.ts` is the specification, and this ADR is why it says what it says.

## Decision

### The contract

Nine verbs: the eight ADR 0001 names, plus `gate`. Every call prints one JSON object and exits with one of these codes:

| Code | Meaning |
|---|---|
| 0 | done |
| 1 | error: bad arguments, a plan that cannot be read, or any failure not listed below |
| 2 | verb not supported (fixed by ADR 0001) |
| 3 | refused, nothing changed: `held`, `not-ready`, `lost`, `no-claim`, `needs-human` or `gate` |
| 4 | the shared remote could not be reached, nothing changed |

`gate` is a verb, not a separate script, because one of its checks, that the branch's lane still holds its claim, depends on where claims live. A tier-2 provider answers it from its own store. As a git-only script, that check could not move with the claims.

### Claim refs name the initiative

A claim is `refs/claims/<initiative>/<ticket>`, not `refs/claims/<ticket>`. A BMAD ref such as `1.2` means epic 1, entry 2 within one initiative, so two initiatives can each have a `1.2`.

### The claim lifecycle

A claim commit records one of three states, and `lanes` derives two more when it reads one.

| State | Recorded or derived | Meaning |
|---|---|---|
| held | recorded by `claim` and `heartbeat` | a lane works the ticket; it lapses at `expires` unless renewed |
| expired | derived | held past `expires`; the next claimant takes it over |
| landing | recorded by `land` | the branch is pushed and waits for review; it does not lapse |
| landed | derived | the ticket's status on origin/main is `built` or `done` |
| released | recorded by `release` | the holder let go; `status` no longer lists it |

`landing` exists because a story's `built` status is written on its branch and reaches main only when its pull request merges. If the claim kept lapsing after `land`, the ticket would read as ready to start on main as soon as the agent stopped renewing, while its pull request still waited for the owner, and a second lane could start it.

Releasing writes a commit; it does not delete the ref. The ref's history stays the whole event log that `lanes events` reads, and the generation keeps counting.

Default leases are 30 minutes for an agent, which renews every 10 minutes or more (ADR 0001, "Consequences"), and 8 hours for a person. This answers ADR 0001's open question about a human lane's claim length, provisionally: change it when `lanes events` shows how lanes actually renew.

A claim puts the lane on its branch, `<epic-slug>/<id>-<slug>`, slugged with BMAD's own `title_slug`. The branch starts from origin's copy if a previous lane pushed one, else from main. If the old holder's worktree is in the same clone and still has the branch checked out, `lanes` detaches it first, keeping its commit and its files, so a takeover on one machine works.

Each worktree fetches claims and main into its own `refs/worktree/lanes/` namespace, so lanes sharing a clone never contend for a ref lock. `refs/worktree/lanes/mine` records the last claim commit the lane wrote; that is how `heartbeat`, `release` and `land` tell `no-claim` from `lost`.

A lane's port comes from a hash of its lane id, moved past any port a live lane already uses.

### Readiness reads a snapshot, not a linked worktree

ADR 0001 says readiness is `tickets.py next` "run in a linked worktree detached at a freshly fetched `origin/main`". `lanes` runs it in a snapshot instead: `_bmad/` and the plan folder of that commit, extracted once per commit under the clone's git directory. The rule, the commit and the answer are unchanged.

Spike 2 preferred a linked worktree for one reason: the active initiative lives in the main checkout's personal config, which an exported copy cannot see. `lanes` now resolves the initiative in the lane, where that config is visible, and always passes it to `tickets.py`, so the snapshot needs no config. A snapshot needs no worktree per reader, no checkout to keep current, and no lock when two lanes read at once.

### The gate trusts only the base

The gate never runs code from the branch it judges. It reads the branch's plan folder as data, using `tickets.py` and the plan folder's location from the pull request's base. A plan that BMAD at the base cannot read fails the gate with exit 1, instead of passing as "carries no ticket".

The gate finds the branch's ticket from the claim that names the branch; failing that, from the ticket whose status the branch changes since its fork point. Its checks are `claim-held`, `prerequisites-landed` (read on the base), `status-built` (read on the branch: `built` or `done`) and `up-to-date`. A branch that carries no ticket, such as a revert or a docs change, is checked for `up-to-date` only.

### Human in the loop

BMAD 7.2.1 marks a ticket `hitl` when a person does part of the work, and sets `plan_checkpoint` and `done_checkpoint` for its orchestrator to honour; its builds read none of the three. Every ticket `lanes` returns carries all three. A claim made with `--human` is a person's. An agent's claim on a `hitl` ticket is refused (`needs-human`), where BMAD only tells its loop to skip one. The checkpoints pass through and are not enforced: the lane's orchestrator honours them as BMAD's does, and the owner's merge stays the human gate every ticket passes.

### What claims guarantee

Claims coordinate lanes that cooperate. They authenticate nobody: anyone who can push can write, delete or forge a claim ref, and a pull request can edit the workflow that runs the gate. This is ADR 0001's honour system, now written down in `SECURITY.md`. Needing claimants without write access remains a tier-2 trigger.

## Consequences

- `src/contract.ts` and `test/` change together. A test weakened to make it pass is a design change and needs its reason stated.
- A `landing` claim whose landing is reverted on main, or whose pull request is closed unmerged, stays `landing`. Only its holder can release it, so its ticket stays out of `ready` until someone clears it by hand: by ADR 0001's own measure, a tier-1 bug. See the first open question.
- Snapshots under the clone's git directory (`lanes/trees/`) hold `_bmad/` and the plan folder of each commit read. The 32 most recent are kept.
- A takeover in the same clone moves the branch off the old holder's commits. Those commits stay at the old worktree's detached HEAD and in the branch's reflog.
- `lanes` assumes the shared branch is called `main`.
- The GitHub adapter does not exist yet. Until it does, `land` reports `mark-ready` as not done instead of failing.

## Open questions

- How a `landing` claim ends when its pull request is closed unmerged or its landing is reverted. Candidates: the GitHub adapter's pull request list, or letting `claim` take over a `landing` claim whose branch no longer exists on origin.
- Whether `plan_checkpoint` should be enforced, for example by the gate requiring an approved plan.
- Whether the shared branch's name should be configurable.
- The gate finds tickets in initiative, program and epic folders only. A backlog ticket built without a claim passes as "carries no ticket".

## Alternatives considered

| Alternative | Outcome |
|---|---|
| `gate` as a script outside the contract (ADR 0001's text) | rejected: its claim check depends on where claims live |
| a claim that keeps lapsing after `land` | rejected: the ticket reads ready on main while its pull request waits |
| deleting the ref on release | rejected: loses the event log and restarts the generation |
| a linked worktree per reader for readiness (ADR 0001's text) | replaced by snapshots, for the reasons above |
| running the branch's own `tickets.py` in the gate | rejected: a branch would judge itself, and CI would run code its author controls |
| refusing an agent's claim on a checkpoint ticket | rejected: BMAD lets the build start and leaves checkpoints to its orchestrator, and the merge is already a human gate |
| signing claim commits | rejected for tier 1: every agent signs as the owner, so a signature proves no more than the push does |
