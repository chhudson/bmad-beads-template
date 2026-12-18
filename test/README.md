# The acceptance suite

#87's acceptance scenario, and the tests ADR 0001 lists for each objective, as one suite. It is
v1's definition of done: step 4 of the plan builds what makes it pass. It is also the
conformance suite for the `lanes` contract (`src/contract.ts`), which an add-on provider must
pass unchanged.

```bash
npm test             # builds the BMAD test project on first run, then runs everything
npm run typecheck
```

CI runs both on every pull request into main and every push to main, on Node 22
(`.github/workflows/test.yml`). Main's branch protection requires the check that job reports,
`test`.

Needs Node 22.18 or later (it runs TypeScript directly), `uv` and `git`. The first run needs the
network: it installs BMAD 7.2.1 headlessly into `node_modules/.cache/bmad-lanes-test/` and
caches `tickets.py`'s one dependency in uv. Later runs are offline.

## What runs

Every test builds its own world in a temporary folder: a bare repository as the shared remote,
the owner's checkout with BMAD and a two-initiative plan (`support/fixture.ts`), lanes as
linked worktrees, other machines as separate clones, and CI runners as fresh clones with no
personal config. Nothing reaches a forge: `LANES_HOST=none`, and every `GH_*` and `GITHUB_*`
variable is stripped from the environment the tests run `lanes` in.

| File | #87 objective (ADR 0001, "Objectives and their tests") |
|---|---|
| `harness.test.ts` | none: shows the world is what the tests assume, and that the race checker sees a broken lock |
| `acceptance/scenario.test.ts` | the scenario end to end: two agent lanes and one human, a dependency pair, an agent killed mid-claim, two landings that conflict |
| `acceptance/readiness.test.ts` | 1, one plan; 3, honest readiness |
| `acceptance/claims.test.ts` | 2, atomic claims |
| `acceptance/gate.test.ts` | 5, ordered landing |
| `acceptance/contract.test.ts` | 6, visibility (the `lanes status` half); 9, add-on seam |
| `acceptance/hitl.test.ts` | the human gates in ADR 0001's table: BMAD's `hitl`, `plan_checkpoint` and `done_checkpoint` reach every ticket, and only a person (`--human`) claims a `hitl` ticket |
| `workflow.test.ts` | not in the conformance suite: the ticket-gate workflow the installer writes (`assets/github/workflows/lanes-gate.yml`) and this repository's CI (`.github/workflows/test.yml`, whose job must stay `test`), checked against GitHub's hardening rules, each check shown to catch a planted mistake, and run through `actionlint` when it is installed |
| `installer.test.ts` | not in the conformance suite: `bmad-lanes install`, `update` and `protect` in a test world's checkout, `protect` against the fake GitHub |
| `bmad-rules.test.ts` | not in the conformance suite: the installed `rules.toml` section passes BMAD's own `resolve_customization.py --check` for every customisable skill and resolves into the build skills and the dev agent; a team's rules survive; the `.gitattributes` line merges two lanes' `deferred-work.md` without a conflict, beside a control file that conflicts |
| `lane-setup.test.ts` | not in the conformance suite: `bmad-lanes lane` makes a worktree that claims, builds and lands; the pre-push guard refuses pushes to main and to claims from every worktree of the clone, lanes still works, a script a branch carries never runs on push, and a pre-push hook of the project's own is left alone |
| `plugin.test.ts` | not in the conformance suite: the Claude Code plugin passes `claude plugin validate --strict` (skipped without the CLI); its version matches the package's; every command an agent is told to run exists; no skill pre-approves a checkout file; the hooks never run one; the session-start and renewal hooks in test worlds |
| `proc.test.ts` | not in the conformance suite: a child process that exits without reading its input does not take lanes down |
| `package.test.ts` | not in the conformance suite: the packed npm package, installed the way the gate's workflow installs it, and both binaries run from `node_modules` |
| `workflows.test.ts` | not in the conformance suite: how this provider reads a project's workflows to warn that nothing runs its tests on pull requests (ADR 0006) |
| `start.test.ts` | not in the conformance suite: `bmad-lanes start` (ADR 0007) with stubs of `claude`, `gh`, `npx`, `herdr-app`, `tmux` and `osascript` first on PATH (`support/stubs.ts`), so no test opens a real session or terminal: the pinned version, the accounts before the claim, refusals that open nothing, each terminal's command line, what `start` says when macOS has not let the shell's app control iTerm or Terminal, the lane policy, `--loop`, `--dry-run`, and `lanes` in a lane whose snapshot cache it cannot write |
| `objects.test.ts` | not in the conformance suite: how this provider writes the files it runs out of the clone's git store (`src/objects.ts`), with trees made by `git hash-object --literally`: a tree that names an entry twice, also as macOS compares names, and a symlink that points anywhere but down from its folder, are refused |
| `land-advice.test.ts` | not in the conformance suite: what this provider's `land` tells a lane whose branch is behind main, including after the owner pressed "Update branch" (ADR 0005) |
| `landed.test.ts` | not in the conformance suite: with a `uv` that always fails first on PATH, `heartbeat`, `land`, `release` and `status` fail rather than read a landed claim as `landing`, and an initiative whose folder is not on main has nothing landed there, BMAD not run for it, nor for a claim naming a folder of main outside the plan; an initiative named by its path from the project root, or under an output folder written with a trailing slash, is still found (ADR 0006) |
| `containers.test.ts` | not in the conformance suite: which top folders of a BMAD plan this provider reads as ticket containers, as BMAD's `tickets.py` does: `program-`, `initiative-` and `epic-` folders, not the record BMAD's migration leaves (`migration-v6-v7/`) |
| `github.test.ts` | not in the conformance suite: this provider's GitHub adapter, against a fake GitHub on 127.0.0.1 (`support/fake-github.ts`): `land`, the token rules, and the pull request list that ends a closed landing (ADR 0003) |
| `acceptance/objectives.test.ts` | 6's pull request half and 7, upgrade path: `todo`, checked outside this suite |

Objective 4 (parallel lanes) is in the scenario: ports, worktrees, and a conflict confined to
code. Objective 8 (evidence) is checked wherever `lanes events` is read.

## Knobs

| Variable | Effect |
|---|---|
| `LANES_CMD` | The provider under test: a path, or a JSON array such as `["node","/path/cli.js"]`. Default: `node src/cli.ts` |
| `LANES_TEST_BMAD_VERSION` | Build the worlds on another BMAD release, as the upstream canary will |
| `LANES_TEST_KEEP=1` | Keep each world's folder after its test, and print where |
