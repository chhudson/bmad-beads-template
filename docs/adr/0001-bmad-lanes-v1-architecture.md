# ADR 0001: v1.0 architecture of bmad-lanes

- Status: accepted (2026-12-15); amended by [ADR 0002](0002-lanes-contract-and-claim-lifecycle.md), [ADR 0004](0004-v0-updater-kept-off-v1-by-tag-shape.md), [ADR 0005](0005-heartbeat-rations-renewals-land-refuses-behind.md), [ADR 0006](0006-tests-required-test-first-landed-claim-ends.md) and [ADR 0007](0007-lane-launcher-and-what-bounds-a-lane.md)
- Decides: issue #87, its open questions 1 to 5 and the rename
- Evidence: the research comments on #87 ([review](https://github.com/chhudson/bmad-beads-template/issues/87#issuecomment-7721896491), [research summary](https://github.com/chhudson/bmad-beads-template/issues/87#issuecomment-7722359552), [hosts](https://github.com/chhudson/bmad-beads-template/issues/87#issuecomment-7722884668), [plan](https://github.com/chhudson/bmad-beads-template/issues/87#issuecomment-7722958034)) and the spike repository chhudson/bmad-v1-spikes at commit 027de19. That repository is private, so the results this ADR rests on are repeated below.

## Context

v0.5 is BMAD 6 plus beads, joined by `scripts/bmad_beads.py`, and distributed as a GitHub template repository. BMAD 7.0.0 (2026-11-29) replaced `epics.md` and `sprint-status.yaml` with a ticket tree, so the bridge has no input left to read. Running parallel lanes on v0.5 also showed that a shared status file conflicts on every merge, and that every agent one person runs claims under the same name (#83, #84).

v1.0 has to let a few people and coding agents build from one BMAD 7 plan, 2 to 4 lanes at a time, without stepping on each other. #87 lists nine objectives; the table at the end maps each to its test.

## Decision

### Plan and status: BMAD 7, repo store

BMAD 7 owns the plan, the dependencies (`after`) and each story's status, kept in the story's plan file. The ticket tree stays on BMAD's `repo` store. Its tracker stores (GitHub Issues, Jira, Linear and others) are not used: on a tracker store `tickets.py mark` and `note` exit 2, BMAD's unattended build loop needs the repo store, and the tracker's status overrides the plan files, which would break readiness.

### beads and Dolt are dropped

| beads did | v1 does it with |
|---|---|
| dependencies | BMAD's `after` entries and epic gates |
| readiness | BMAD's own `tickets.py next`, read from `origin/main` (below) |
| claims | claim refs (below) |
| discovered work | `bmad-build-auto` writes `deferred:` into the plan's frontmatter; Sofia promotes items to `backlog/`. There is no `discovered-from` link |
| durable memory | a committed file loaded through `persistent_facts` in `_bmad/custom/rules.toml` |
| human gates | `plan_checkpoint` and `done_checkpoint` on entries, enforced by the orchestrator, and pull request review |
| decisions | ADRs in `docs/adr/` |

None of the research found a reason to keep beads: what it alone offered here, leases and a merge slot, is the coordination layer's own job, and keeping it would duplicate BMAD's `after` graph.

### Claims: compare-and-swap refs on the shared remote

A lane claims a ticket by creating `refs/claims/<ticket>` on the shared remote, and renews, releases or takes over a claim by updating that ref, always with an explicit lease: `git push --force-with-lease=refs/claims/<ticket>:<expected>`. An empty `<expected>` means the ref must not exist. The ref points at a commit whose message carries the lane id, the expiry time and a generation number; each claim commit's parent is the previous one, so the ref's history is the claim's event log.

- The lane id is `<user>@<host>/<worktree name>`, never the git or GitHub login, because one person's agents share those (#83).
- An expired claim is taken over at claim time by the next claimant, with the lease set to the value it read. No clean-up job is needed for correctness.
- Claiming fails closed: if the remote cannot be reached, the lane does not start.

Spike 1 measured this on github.com with four lanes started within 5 ms of each other. All 70 races (50 creates, 20 takeovers) had exactly one winner, and GitHub's own servers refused every loser (`cannot lock ref …: reference already exists`, and `is at <winner> but expected <old>`). All 20 attempts to release a claim with a stale lease were refused. A control with plain forced pushes reported four winners every time, so the check does see a broken lock. A claim push took a median of 1.8 s.

### Readiness: BMAD's own rule, read from origin/main

`tickets.py` counts a prerequisite as met at `in-review`, `built` or `done`. Builds write that status into the story's plan file and commit it on the lane's branch, so status reaches main only when the story's pull request merges. Readiness is therefore BMAD's own `tickets.py next`, run in a linked worktree detached at a freshly fetched `origin/main`, minus tickets with a live claim. This answers #87's open question 4: a ticket is ready only when its prerequisites have landed.

Spike 2 measured this on BMAD 7.2.1, twice: story 2 waited while story 1 was built on its branch and while that branch was pushed, became ready when it was squash-merged, and waited again when the merge was reverted. Two rules come with it:

- Never read readiness from a lane's own tree. There, story 2 read ready as soon as story 1 reached `built`, before it had landed.
- Use a linked worktree, not an exported copy: the active initiative lives in the main checkout's gitignored `config.user.toml`, which a linked worktree reads. CI has no such file, so the `ready` command always passes the epic folder explicitly.

### Lanes

One git worktree per lane, on a branch named after the ticket's epic: `<epic-slug>/<id>-<slug>`. `bmad-build-auto` halts on a branch that does not fit the epic, and that check is the model's judgement rather than code, so the name removes the doubt. Lanes are dispatched with an explicit ticket (`ticket <ref>`), because `bmad-build` with no argument picks the first ready ticket from its own copy of the tree. Lanes use `bmad-build-auto`, which records deferred findings in the plan's frontmatter; interactive `bmad-build` and `bmad-code-review` append to the shared `deferred-work.md`. Ports and local databases are derived from the lane id. Spike 5 found that a fresh lane worktree stays clean after BMAD renders a skill there: the only cache is the render snapshot, which is keyed by content and gitignored.

### Landing and review

Work lands on main through pull requests. Main's rules: pull requests required, no bypass for admins, and three required checks: the tests, the ticket gate, and "up to date with main". The ticket gate is a plain script any CI can run; it fails a pull request whose story's prerequisites have not landed on the base, whose own status is not `built` or later, or whose lane no longer holds the claim. GitHub's merge queue is not used: it needs a repository owned by an organization.

Human review is an honour system in tier 1. Agents run under the owner's own GitHub account, and a pull request's author cannot approve it, so the required number of approvals is 0. The rule, written into `AGENTS.md`: agents open pull requests but never approve, merge or arm auto-merge; the owner merges. Admin bypass stays off even so, because it is what keeps status changes flowing to main only through pull requests. Revisit this, with a separate identity for agents (a GitHub App or a machine user), when a second person or an unattended agent joins a project.

### The lanes command and its contract

Coordination is one command-line contract, `lanes <verb>`, with JSON output and a fixed table of exit codes: `ready`, `claim`, `heartbeat`, `release`, `land`, `status`, `events`, `capabilities`. Exit 2 means "verb not supported", so older providers keep working as verbs are added. `events` writes the claim log every measurement is computed from. The acceptance scenario of #87 (two agent lanes and one human, a dependency pair, an agent killed mid-claim, two landings that conflict) is the contract's conformance suite.

Claims, readiness and events use only git, so they work against any single authoritative git remote. Six operations touch the host: open a draft pull request, mark it ready, arm auto-merge, post a status check, list pull requests, and protect the main branch at setup. v1 builds the GitHub version only, and builds no provider switching until a second provider exists. Peer-to-peer hosts cannot give one authoritative remote, so they are out of scope.

The installer, the `lanes` command and the plugin are one TypeScript codebase in strict mode, published as one npm package that runs on Node 22 or later, which BMAD 7 already requires. One language lets the three share code, and the types of the contract's JSON output become the specification that add-on providers and the conformance suite check against. Startup time does not decide it: on the development machine Node starts a script in about 30 ms, and a claim spends about 1.8 s waiting on GitHub.

BMAD's `tickets.py` stays as BMAD ships it. `lanes` runs it through `uv`, as BMAD's own skills do, and validates its JSON output against typed schemas at the boundary, so a change in a new BMAD release fails loudly instead of being misread. The weekly upstream canary runs the same check against BMAD's latest release.

### Visibility

The pull request list is the board: a draft means held, ready for review means waiting to land, merged means landed. `lanes status` reads the claim refs and is the authoritative view. There is no GitHub Issues mirror in v1. This answers #87's open question 2.

### Tiers

Tier 1 is everything above. A coordination service (tier 2) stays a design on paper; if it is ever built, it holds one Durable Object (or equivalent) per project, expires leases when read rather than by alarm, and implements the same contract. Third-party coordination servers are candidates for tier 2 only if they implement that contract; Concord MCP (Get-Concord-AI/concord-mcp, whose maintainer offered on #87 to trial it) claims files rather than tickets, and an MCP server cannot make GitHub refuse a merge, so it could at most sit behind the contract. Tier 3 (hosted workspaces and sandboxed gates) is dropped: cloud agents such as Claude Code on the web are lanes, which the contract already lets claim, renew and land.

Move to tier 2 only on one of these, sustained for about three weeks: one plan spans several repositories; claimants must not hold write access to the repository; client clocks across machines cannot be trusted for lease expiry; claim operations meet GitHub's rate limits; or more than about three stale-base updates a week are done by hand. These must read zero in tier 1, and a non-zero is a tier-1 bug: claims cleared by hand, dependents started before their prerequisites landed, runtime collisions between lanes, claims without a lane id.

### Distribution: an installer and a plugin, not a template

`npx bmad-lanes install`, and `update`, write and own the files a project needs to be correct: the `lanes` command, the ticket-gate workflow, BMAD overrides and `rules.toml`, an `AGENTS.md` section, a pre-push hook, main's branch rules and worktree setup. It runs per repository or at a workspace root, and it rewrites only the files and marked blocks it owns. A Claude Code plugin, `lanes`, in the `bmad-lanes` marketplace that this repository hosts, adds skills such as `/lanes:claim` and `/lanes:status`, hooks that renew a lane's claim and show its ticket at session start, and a setup skill that runs the installer. A lane without the plugin must still work and still be guarded, because CI, GitHub, BMAD and non-Claude agents read only the repository.

The GitHub template model is retired with v1: "Use this template", `update_from_template.py` and `new_project.py` are replaced by the installer. This repository becomes the product's source, its release channel (a tag is a version for npm and the plugin), its plugin marketplace and its issue tracker.

### Name

The repository, the npm package and the marketplace are all named `bmad-lanes`; the plugin is `lanes`, so its commands read `/lanes:<verb>`. The repository is renamed at the v1.0 release. GitHub keeps redirecting git clone, fetch and push from the old name as long as no new repository takes it, so v0 projects keep updating.

## Consequences

- Claims, renewals and code pushes share GitHub's recommended budget of 6 pushes per minute per repository. Renewals run every 10 minutes or more; claim refs may move to a separate small repository if that proves tight.
- Lease expiry trusts each client's clock. On one machine that is safe; across machines it is a tier-2 trigger.
- GitHub cannot tell an agent's approval from the owner's, so "a human reviewed it" rests on the honour system until agents get their own identity.
- `tickets.py` has no write lock yet (BMAD-METHOD issue 3411, fix in pull request 3412). Lanes must never share one working copy of the ticket tree.
- BMAD's orchestrator contract finds a ticket's commits by assuming one branch worked serially; the lanes orchestrator uses each pull request's commit range instead.
- Moving a v0.5 project to v1 runs BMAD's own migration, which an agent carries out, then the installer. beads data is not migrated.
- v0 stays on the `v0` branch for fixes only. Before v1.0.0 is tagged, v0.5.2 stops v0's updater from moving to 1.0 by itself and points to the upgrade guide. At the v1.0 release the repository's template flag is turned off, which also ends v0's `new_project.py`.

## Open questions

- In a workspace of several repositories, which repository holds the claim refs, and what "landed" means when one story's pull requests span repositories.
- Where `done` is written. Dependents unblock at `built`; only epic gates wait for `done`.
- The claim length for a human lane.
- Whether a hookify guard that blocks merge and approve commands in agent sessions ships in v1 or later.
- Whether `raw.githubusercontent.com` links follow the rename; test on a throwaway repository first.

## Alternatives considered

| Alternative | Outcome |
|---|---|
| beads on a shared Dolt server (#87 option A) | dropped, see above |
| a Cloudflare coordination Worker (option C) | kept on paper as tier 2 |
| BMAD's GitHub Issues store as the plan or the board | rejected: it switches off `mark`, `note` and the unattended loop, and overrides plan status |
| bmad-loop as the orchestrator | rejected: its parallel mode is unreleased and experimental, and it opens no pull requests by design. Its admission rule (wait until prerequisites have landed) is the one adopted here |
| GitHub merge queue | unavailable to repositories owned by a personal account |
| GitLab, self-hosted Forgejo, Rust-based hosts (Tangled, Radicle) | GitHub for now, behind the six-operation host adapter. GitLab is the strongest alternative; Radicle cannot give atomic claims |
| keeping the template repository | replaced by the installer and plugin |
| a separate agent identity (spikes 3 and 4) | deferred until a second person or an unattended agent joins |
| Python for the `lanes` command | rejected: `npx` makes the installer JavaScript regardless, so Python would mean two languages, and Python scripts shipped inside an npm package |
| Rust or Go for the `lanes` command | rejected: their advantage is a binary that needs no runtime, but BMAD already guarantees Node and `uv`. Shipping a native binary through npm means one package per platform (Biome publishes eight) built in a CI matrix, or a download at install time that fails under `--ignore-scripts` |
| porting BMAD's `tickets.py` to TypeScript, Rust or Go | rejected: it is BMAD's code (3,967 lines at v7.2.1), BMAD shipped five releases in its first nine days, and readiness is trustworthy precisely because it is BMAD's own rule unchanged. A port would fork that rule and need every upstream change re-implemented. `tickets.py next` answers in about 134 ms, so speed gives no reason either |

## Objectives and their tests

| #87 objective | Test |
|---|---|
| 1. One plan | `lanes ready` equals BMAD's `tickets.py next` on `origin/main`, minus claimed tickets |
| 2. Atomic claims | spike 1's race as a conformance test; a killed lane's claim taken over after expiry; a stale release refused |
| 3. Honest readiness | spike 2's sequence: built, pushed, landed, reverted |
| 4. Parallel lanes | worktree per lane, ports from the lane id, no conflicts in tracking files across two parallel landings |
| 5. Ordered landing | a dependent's pull request fails the ticket gate until its prerequisite has landed; a stale base must be updated before merging |
| 6. Visibility | `lanes status` and the pull request list show the same holders and the same waiting set |
| 7. Upgrade path | migrate one real v0.5 project and keep the transcript |
| 8. Evidence | every measurement above computed from `lanes events` |
| 9. Add-on seam | the contract and its conformance suite; a second provider passes the same suite |
