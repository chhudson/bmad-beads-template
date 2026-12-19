# Agent operating protocol: bmad-lanes v1

This repository builds bmad-lanes: coordination for several people and coding agents building from
one BMAD 7 plan, 2 to 4 lanes at a time. It is released from `main`, first as 1.0.0 on 2026-12-15. The
design is [ADR 0001](docs/adr/0001-bmad-lanes-v1-architecture.md), accepted 2026-12-15. Read it
before changing anything. A change that contradicts it needs a new ADR, not a quiet edit.

v0.x (BMAD 6 and beads) lives on the `v0` branch and takes fixes only. Nothing from v0 is
carried over here except the licence, the security policy, `docs/references/` and Dependabot.

## How the work is ordered

Issue #87 held the plan for v1. It closed on 2026-12-18, when the first real v0.5 project had moved
to 1.x with `UPGRADING.md`. What is left to do is in the open issues.

#87's acceptance scenario is a test suite (`test/`, with the contract it checks in
`src/contract.ts`). That suite is v1's definition of done, and the conformance suite every add-on
provider must pass. Weakening a test to make it pass is a design change: say so, and say why.

## What is built

The `lanes` command (`src/`) passes the suite: claims, readiness, status, events and the ticket
gate, in plain git. On GitHub, `land` opens or readies the lane's pull
request, and the open pull request list ends a `landing` claim whose pull request closed (ADR 0003).
`npx bmad-lanes install` writes into a project the gate's workflow, `.lanes/lanes`, a pre-push
guard, and sections of AGENTS.md, BMAD's `rules.toml` (so the build skills claim, renew and land),
`.gitattributes` and `.gitignore`. `bmad-lanes protect` makes the gate a required check on main,
`bmad-lanes lane <name>` makes a lane worktree, and `bmad-lanes start` opens Claude Code in one under
the lane policy (ADR 0007). The Claude Code plugin `lanes` is in `plugin/`. The release steps, and a
record of every release, are in `docs/release-checklist.md`.

## Rules

- Commit locally. Pushing, opening pull requests and merging are the owner's decisions.
- `main` is protected: a change reaches it through a pull request whose `test` check
  (`.github/workflows/test.yml`) passes, with linear history.
- Agents never approve, merge or arm auto-merge a pull request (ADR 0001, "Landing and review").
- Before asserting an API, flag or limit of a library, grep its vendored
  `docs/references/<tool>/*llms-full.txt`. For a library not vendored yet, use the Context7 docs
  server. Never paste code out of a web search result.
- BMAD's `tickets.py` is BMAD's code. Call it, never copy or port it.
- Prose is reviewed against `docs/references/style/anti-ai-slop/README.md`.
- Out-of-scope work you find goes in your summary for the owner. Don't widen the change.
