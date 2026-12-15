# ADR 0003: a landing claim ends with its pull request

- Status: proposed (2026-12-15)
- Amends: ADR 0002, "The claim lifecycle"; answers its first open question
- Evidence: `test/github.test.ts`, the six "pull request list" tests, against a fake GitHub. Two of them were seen to fail with their guard removed.

## Context

ADR 0002 made a `landing` claim never lapse, so a ticket whose pull request waits for review is not offered to another lane. Its first open question was the cost: when the pull request is closed without merging, or merged and then reverted, the claim stays `landing` for good. Only its holder can release it, so the ticket stays out of `ready` until someone clears it by hand, which ADR 0001 counts as a tier-1 bug.

## Decision

A `landing` claim lives while its branch has an open pull request from this repository. `lanes` asks the host adapter for the head branches of the open pull requests whenever it reads a `landing` claim, in `ready`, `claim` and `status`. A `landing` claim whose branch is not among them reads as `expired`, and the next claimant takes it over as it would any expired claim. The new lane starts from the pushed branch, so the work so far is not lost.

- A landing that merged reads `landed`, from the ticket's status on main, before the pull request list is consulted.
- A landing merged and then reverted: the ticket is no longer built on main and its pull request is closed, so the claim reads `expired`.
- When the host cannot answer (`LANES_HOST=none`, no token, no network, a malformed reply), every `landing` claim stays live. Not knowing is not read as closed.
- A pull request from a fork does not count, even from a branch of the same name.
- If a pull request is merged after `claim` fetched main but before the host answered, the claim would read `expired` against a stale main and could take over a ticket that has just landed. So before taking over a `landing` claim, `claim` fetches main and reads the plan again.
- The gate does not consult the list: a pull request's gate runs because that pull request is open.

The list lives behind the host adapter (`openBranches`). A GitLab or Forgejo adapter answers it from merge requests; the rule above does not change.

## Consequences

- `ready`, `claim` and `status` make one paginated call to the pull request list when, and only when, a `landing` claim is among the claims they read. It counts against the token's API rate limit.
- Without a host adapter that can answer, ADR 0002's gap remains: someone clears the claim by hand.
- A pull request closed and reopened before anyone takes the ticket over is `landing` again, since the claim record never changed. If a lane took it over meanwhile, that lane works on the same branch, since a ticket's branch name never changes: the reopened pull request is now the new lane's, and the old lane's `heartbeat`, `release` and `land` are refused as `lost`.
- Converting a ready pull request back to a draft keeps it open, so the claim stays `landing`.

## Alternatives considered

| Alternative | Outcome |
|---|---|
| take over a `landing` claim once its branch is deleted from origin | rejected: git-only and host-neutral, but GitHub deletes a merged pull request's branch only when a repository turns on "Automatically delete head branches", and never a closed one's (docs.github.com, "Managing the automatic deletion of branches", checked 2026-12-15), so most stuck claims would stay stuck |
| let a `landing` claim lapse after a long lease, say a week | rejected: it frees the ticket while a slow review is still under way |
| release the claim from a workflow when its pull request closes | rejected for tier 1: pushing a claim ref needs a token with `contents: write` in a workflow any pull request can trigger |
