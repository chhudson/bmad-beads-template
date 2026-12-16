# ADR 0006: tests are a required check, test-first is a project rule, and a landed claim ends

- Status: accepted (2026-12-16); amended by [ADR 0007](0007-lane-launcher-and-what-bounds-a-lane.md)
- Amends: ADR 0001, "Landing and review" (the three required checks); ADR 0002, "The contract" and
  "The claim lifecycle" (what `heartbeat`, `release` and `land` answer once a claim's ticket has
  landed, and what `heartbeat` returns)
- Evidence: the 1.0.2 field test on chhudson/lanes-todo, 2026-12-16, findings F11 to F14. That
  repository is private, so the facts this ADR rests on are repeated below.

## Context

The 1.0.2 field test ran two headless Claude Code lanes on lanes-todo, a BMAD 7.2.1 project.
ADR 0005's changes held: ticket 3's agent claim was renewed 4 times in 55 minutes, never closer than
10 minutes apart, and a claim of ticket 4 before ticket 3 had landed was refused `not-ready`. It
also found four things the design leaves open.

**Nothing in the project's CI runs its tests (F14).** lanes-todo's one workflow is the ticket gate,
and `protect` made only `ticket gate` a required check. ADR 0001 names three required checks for
main: the tests, the ticket gate, and up to date. It leaves the first to the project, and
bmad-lanes says nothing when a project has none. Every merge so far was tested only on the laptop of
the lane that built it; ticket 3's own build reported "No CI job runs the tests either."

GitHub's docs, checked 2026-12-16, set what such a check can guarantee. A `pull_request` workflow
runs on the pull request's merge branch: "Your CI tests run against the merged result, not just the
head branch alone" ("Events that trigger workflows"). With "Require branches to be up to date
before merging", the default for required checks and the setting `protect` writes, the branch must
contain main before it merges, so a required test check has passed on what lands. Without it,
"Status checks may fail after you merge your branch if there are incompatible changes with the
base branch" ("Available rules for rulesets"). GitHub has no required check after a merge: a
workflow on `push` to main runs the tests again on what landed, and catches anything that reached
main another way.

**Test-first came from one person's settings.** Lane a's build planted faults in scratch copies to
watch its checks fail, and its review found a real hole (no Host or Origin check, so another site
could add a todo) and fixed it with tests it first saw fail. That habit came from the owner's
personal `~/.claude/CLAUDE.md`, which every Claude Code session on that machine loads. BMAD 7.2.1's
build skills do not ask for test-first, and a teammate's lanes would not load the owner's file.
Anthropic's guidance for Claude Code calls writing tests first and confirming they fail "an
Anthropic-favorite workflow" ("Claude Code: Best practices for agentic coding"), and Mathews and
Nagappan measured 9 to 30% better correctness on function-level benchmarks when the model was given
the tests (arXiv 2402.13521).

**After a ticket lands, its lane still reads it as landing (F12).** `heartbeat` answers from the
lane's own last claim record and never reads main; `status` reads main and says `landed`. At session
start the plugin's hook told both lanes they held a ticket whose pull request "waits for review",
and one agent repeated that as fact. A lane that goes straight to `bmad-build-auto ticket <n>`
would halt: the rule's activation check sees `heartbeat` exit 0 holding another ticket.

**A build cannot find its lane's port (F13).** Lane a's build started its server on port 3001, not
on the port its claim gave the lane (26354). Only `claim`'s output carries the port, so a build in a
later session has no way to read it, and the rules never mention it.

**`update` repeats install's note (F11).** It ends by telling the project to run `protect` once the
gate's workflow is on main, though this project's ruleset already exists.

## Decision

### The project's tests are a required check, and bmad-lanes says so when they are missing

bmad-lanes does not write a test workflow. A BMAD project can be in any language, and its test
command, runtime and services are the project's choices: an agent can research them for the project
against the bar below. bmad-lanes makes the gap visible instead:

- `install` and `update` look for a workflow, other than the gate's, that runs on `pull_request`.
  Finding none, they end with a warning: the gate checks the ticket, not the code; nothing runs
  this project's tests before a merge; the README says what such a workflow needs.
- `protect` reads the workflows on origin/main. When it would require only the gate, it warns,
  naming the jobs of the workflows that run on `pull_request` (an Actions job's name is its check's
  name) and the `--require-check <name>` that would require one, or saying that no workflow does.
  A check from another CI is not seen, and `--require-check` takes it all the same.
- The README's "Setting up a project" gains a step: a workflow that runs the project's tests on
  `pull_request` and on `push` to main, made required with `protect --require-check`. It gives the
  bar this repository's own CI meets (`checkCi` in `test/support/workflow-checks.ts`): triggers
  `pull_request` and `push` only, never `pull_request_target`; `permissions: { contents: read }`;
  actions pinned to a commit with a version comment; no `${{ }}` inside `run:`;
  `persist-credentials: false` on the checkout; a stable check name. It suggests making that
  workflow a ticket in the plan, so that a lane builds it test-first like any other work, the owner
  reviews it, and `protect --require-check` makes it required once it has landed.

Both are warnings. Nothing refuses: a project may run its tests on another CI, whose check
`--require-check` accepts from any source (SECURITY.md), or may not have tests yet.

### Test-first is a project rule

The rules bmad-lanes installs gain a persistent fact for `bmad-build` and `bmad-build-auto`:

> bmad-lanes: test first. Write each test before the code it checks, run it, and watch it fail for
> the reason you expect; then write the code that makes it pass. Never weaken, skip or delete a
> test to make it pass: if a test is wrong, say why in the plan. Record each red run in the plan.

The Lanes section of AGENTS.md says the same for agents that do not run BMAD's skills. Nothing checks
the order mechanically: CI sees only the result. The rule, the plan's record of red runs, and the
owner's review are the controls.

### Check, don't assume is a project rule

Added 2026-12-16 at the owner's request, before release. Tests catch a wrong assumption about the
project's own code; a fact about code or a service the build did not write can be wrong in a way a
test built on the same memory repeats. BMAD 7.2.1 asks for evidence only in its research skill,
`bmad-deep-recon` ("Never conclude from training data alone"), not in its build skills. This
session's own record shows the need: `protect`'s warning was first designed on check runs, until
GitHub's docs showed that a pull request's checks run on its merge branch. The rules gain a second
persistent fact for the same skills, and the Lanes section says the same:

> bmad-lanes: check, don't assume. When the change relies on a fact about code or a service it did
> not write (an API, a flag, a default, a limit, how a version behaves), check it in this session
> before relying on it: the project's vendored docs if it keeps them, then the library's or
> vendor's own docs (through a docs server if this session has one), then web search with the
> search tools this session provides. Prefer the vendor's own pages, confirm a figure that matters
> in two independent sources, and never paste code from a search result. Record each such fact in
> the plan with where you checked it, and say what you could not check.

It names no search provider: a session uses the tools it has, and a project that prefers one names
it in its own settings, for BMAD's research skill in `external_sources`. As with test-first, the
plan's record is what review checks.

### A landed claim ends

`heartbeat`, `release` and `land` read main when the lane's claim is `landing`, the one state under
which its ticket can land. While the ticket's status on main is `built` or `done`, the claim has
ended: the verb answers `no-claim` (exit 3), as for a lane that never claimed. The rules need no
change: the activation check claims on exit 3, and the session-start hook says the lane holds no
ticket. The lane keeps its record of the claim, so the answer follows main: a landing that was
merged and then reverted is not built on main, its claim reads `landing` again, and ADR 0003 still
ends it. The lane's next claim replaces the record.

### Every build can read its lane's port

`heartbeat`'s output gains `lane`, the same `{ id, port }` that `claim` returns. The build rules say
that a server the build starts listens on that port, read from `.lanes/lanes heartbeat`.

### `update` stops repeating install's note

`update` names `protect` only when it creates the gate's workflow, not when it rewrites it.

### The contract stays version 1

`heartbeat` gains a field, and `no-claim` now also covers a claim whose ticket has landed. Exit 3
still means "refused, nothing changed", and a consumer written for 1.0 still reads every output.

## Consequences

- A project without tests in CI sees the warning at every `install`, `update` and `protect` until it
  adds them. Nothing is refused.
- Test-first and checking facts hold as well as agents follow rules, and F8 showed they follow
  them loosely. The plan's record of red runs and of checked facts gives review something to check.
- `heartbeat`, `release` and `land` on a `landing` claim run `tickets.py status` on main once, as
  `status` already does.
- After its pull request merges, a lane no longer reports its ticket as waiting for review; until it
  merges, the claim reads `landing` as before.
- Tests that call `heartbeat` on a landed claim and expect exit 0 change with the design.

## Alternatives considered

| Alternative | Outcome |
|---|---|
| bmad-lanes writes the test workflow (`install --test-command`) | rejected for now: it would own another file and its pins in every project, and the right setup is the project's; an agent can research it against the README's bar |
| `protect` refuses to run without a test check | rejected: a project may test on another CI or have no tests yet; a warning leaves the decision with the owner |
| enforcing test-first order in CI, such as a test-only first commit | rejected: CI cannot see the order honestly, and a required commit shape is easy to fake |
| mutation testing in CI | deferred: it measures whether tests can fail, but it is heavy and language-specific |
| `protect` reads the check runs on main's latest commit (the ADR's first text) | replaced before release: a `pull_request` workflow runs on the pull request's merge branch, so a squash-merged commit on main carries only `push` checks, never the gate's or a test job that runs on pull requests only |
| the lane forgets a landed claim (the ADR's first text) | replaced before release: answering from main on each call needs no state, and follows a landing that is later reverted |
| `heartbeat` returns the claim as `landed` | rejected: the rules and the hook would have to treat `landed` as holding nothing; `no-claim` already means that everywhere |
| the port passed to the build as an environment variable | deferred to a lane launcher, which needs its own ADR; `heartbeat` works in any session |
