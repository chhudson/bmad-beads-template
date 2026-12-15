# Upgrading

What to do when a bmad-lanes release asks for more than `npx bmad-lanes update`. The newest
release comes first.

## v1.0.0: from bmad-beads-template v0.5 to bmad-lanes

If v0's template updater printed this section (`update_from_template.py` or `/update-template`),
undo that run first: it merged bmad-lanes' own source into your project. Run the `undo.sh` it
wrote, `bash .template-update/<timestamp>/undo.sh`, then follow the steps below. v1 is not a
template release, and v0's updater cannot move a project to it.

v1 replaces the template. BMAD 6 becomes BMAD 7, whose plan is a ticket tree instead of
`epics.md` and `sprint-status.yaml`. beads, Dolt and the bridge are removed. bmad-lanes adds
claims, readiness read from `origin/main`, and landing through pull requests; why is in
[ADR 0001](docs/adr/0001-bmad-lanes-v1-architecture.md). The whole upgrade is one branch and one
pull request, made from one clone.

These steps were rehearsed on 2026-12-15 in a throwaway copy of a v0.5.0 project: BMAD 6.10,
bd 1.4.0, 6 epics and 42 stories, 36 of them done. BMAD's own migration (step 5) was the long
part, about 35 minutes of agent time.

### Before you start

- Node 22.18 or later, `uv` and `git`, and `bd` still installed for step 2.
- A coding agent that runs BMAD skills, such as Claude Code. BMAD 7's setup and its v6
  migration are carried out by the agent, and they ask you questions along the way.
- No story in progress or in review. BMAD's migration asks to finish those in v6 first, which is
  the easier path. Land or close every story branch.
- No uncommitted work in the clone you upgrade from.

What does not carry over: the beads database itself (closed issues, history, Dolt branches),
v0's template updater, and BMAD 6 modules that are not part of BMAD's core. Step 2 keeps an
export of the database, and step 6 moves what is still open.

### 1. A branch for the upgrade

```bash
git fetch origin
git switch --no-track -c chore/upgrade-to-bmad-lanes origin/main
```

`--no-track` matters: a branch that tracks `origin/main` pushes to main by default, which the
pre-push guard bmad-lanes installs refuses.

### 2. Keep what only beads knows

`sprint-status.yaml` already holds every story's status, but beads holds two things nothing else
does: open work that is not a story (discovered work, deferred review findings, ideas), and what
agents saved with `bd remember`. The rehearsal project had 8 open beads of that kind and 10
memories, six of them recorded rulings.

```bash
bd export --include-memories -o ../<project>-beads.jsonl     # an archive, outside the repo
bd list --exclude-label story --type task -n 0              # open work that is not a story
bd memories                                                 # what agents were told to remember
```

Keep the archive and the two lists for step 6.

### 3. Take v0 out

Turn beads' git hooks off. The setting is per clone, so every other clone does it too (step 9):

```bash
git config --unset core.hooksPath
```

Remove the files v0 owned:

```bash
git rm -r -q .beads .claude/commands/update-template.md \
  .github/workflows/bmad-beads-bridge.yml .github/workflows/upstream-canary.yml \
  .template-version UPGRADING.md docs/BLUEPRINT.md Taskfile.yml \
  scripts/bmad_beads.py scripts/test_bmad_beads.py scripts/canary.py scripts/fixtures/canary-epics.md \
  scripts/bootstrap.sh scripts/update_from_template.py scripts/test_update_from_template.py \
  scripts/new_project.py scripts/test_new_project.py
rm -rf .beads .template-update .beads.gate.lock
```

Leave out any of these you have made your own (a `Taskfile.yml` with your tasks in it, say), and
edit them instead.

Remove v0's BMAD overrides from `_bmad/custom/`: `bmad-architecture.toml`,
`bmad-build-auto.toml`, `bmad-build.toml`, `bmad-code-review.toml`,
`bmad-correct-course.toml`, `bmad-create-epics-and-stories.toml`, `bmad-prd.toml`,
`bmad-product-brief.toml`, `bmad-retrospective.toml` and `bmad-sprint-planning.toml`. Keep
`config.toml`. If you added lines of your own to these files, put them back in fresh files that
hold only those lines. Leave none of v0's lines behind. BMAD 7 appends lists from each layer but
replaces single values, so a v0 `on_complete` left in `bmad-build-auto.toml` would replace the
one bmad-lanes adds: the build would run beads' sync instead of landing.

Then take beads out of the files v0 wrote into, keeping your own edits:

| File | Remove |
|---|---|
| `AGENTS.md` | the section "Agent operating protocol — BMAD × beads" to the end of the file, after moving any lines of your own out of it |
| `CLAUDE.md` | the block from `<!-- BEGIN BEADS INTEGRATION` to `<!-- END BEADS INTEGRATION -->` that `bd setup` wrote, and any beads guidance of your own |
| `.claude/settings.json` | the `SessionStart` hook `bd prime --hook-json`, and the `permissions.allow` entries for `bmad_beads.py` and `bd` |
| `.gitignore` | the beads, Dolt and `.template-update/` lines |
| `SECURITY.md` | the rows of "What runs without asking" for `bd`, the bridge, bootstrap, the updater and the canary |
| `.github/pull_request_template.md` | the `Bead:` line and the bridge's checklist items |
| `README.md` | the bridge's commands and the template link |

This search finds the rest:

```bash
git grep -n -i -E 'bmad_beads|beads|bootstrap\.sh|update_from_template|(^|[^[:alnum:]_])bd (ready|show|list|prime|close|create|dolt|remember|update)'
```

Commit.

### 4. BMAD 6 to BMAD 7

Install BMAD 7 over BMAD 6. 7.2.1 is the release bmad-lanes 1.0 is tested with.
`--no-telemetry` turns off the reporting of the `skills` CLI that BMAD's installer wraps; use it
in a client's project.

```bash
npx -y bmad-method@7.2.1 install -m method -t claude-code -y --no-telemetry
```

It reports the BMAD 6 install it found and goes on: `-y` takes the defaults, which skips its
question about moving from v6.

Then ask your agent for `bmad setup`. In the rehearsal it asked two team settings (a design
system path, and whether the repository is one of several), offered to remove 31 retired v6
skills such as `bmad-sprint-planning` and `bmad-create-epics-and-stories`, and offered to clean
up v6 configuration after copying `_bmad/` to `.v6-v7-migration-backup-<datetime>/`. Say yes to
both. The backup folder is gitignored; keep it until step 5 is done.

BMAD 6 modules outside BMAD's core are not upgraded with it. Setup leaves their skills in
`.claude/skills/` and their folders in `_bmad/`; remove them, with any hooks they put in
`.claude/settings.json`. `bmad setup` can add BMAD 7 successors: `toolsmith` for bmb, `creative`
for cis. Do not run `bmad-loop` in a project that uses lanes, because it takes tickets without
claiming them. The dev agent's unattended loop does that job, and bmad-lanes points it at
`lanes ready`.

Setup leaves removed modules' tables in `_bmad/config.toml` (`[modules.cis]` and the cis agents,
in the rehearsal). BMAD calls that file installer-managed, so leave them; they name no skill that
exists. Commit.

### 5. Move the plan: `bmad migrate method`

Ask your agent for `bmad migrate method`. It follows BMAD's `migration-1.toml`: it backs up the
output folder, takes an inventory of the planning and implementation folders, asks its questions,
and writes a plan (`_bmad-output/migration-v6-v7/migration-v6-v7.md`) that you approve before
anything moves. It then turns the planning folder into an initiative, `epics.md` and
`sprint-status.yaml` into a ticket tree, and each v6 story file into a plan beside its ticket. It
commits after each step and checks the result against 14 items of its own.

In the rehearsal the plan raised 14 questions, among them each epic's "Done when" line, whether
stories not started get a plan (no; they stay entries until someone builds them), and what to do
with a requirement no epic covers. The migration made 12 commits, moved files with `git mv` so
their history follows them, and passed all 14 checks. `tickets.py next` then offered the same 6
stories that had been ready in v6.

It lists, but does not change, files outside the plan's folder that still name the old paths:
47 lines in 27 files in the rehearsal. Fix them yourself and commit. One was a CI script that
read `deferred-work.md` and `sprint-status.yaml` from the old implementation folder: it failed
until it read the ticket tree instead. `sprint-status.yaml` is archived and never changes again.

### 6. Bring beads' open work and memories across

For each open bead from step 2 that is still this project's work, add a backlog entry with BMAD's
own tool. It reads one JSON object on standard input:

```bash
echo '{"type": "story", "title": "…", "description": "…", "notes": ["From bead <id>"]}' \
  | uv run _bmad/method/scripts/tickets.py add _bmad-output/backlog
```

`type` is `story`, `bug` or `spike`. A bead that needs a person's decision before work starts gets
`"plan_checkpoint": true`. Planning work fits better as a line in the initiative's Notes. Leave out
beads the upgrade made obsolete; they stay in the archive.

Backlog entries are not in the active initiative, so plain `.lanes/lanes ready` does not list
them. `.lanes/lanes ready --initiative backlog` does, and `claim <id> --initiative backlog`
claims one.

Put the memories that are still true in a committed file, such as `docs/memory.md`, and load it
through a rule of your own in `_bmad/custom/rules.toml`, outside the bmad-lanes section:

```toml
[[rules]]
id = "project-memory"
match = ["bmad-build", "bmad-build-auto", "bmad-code-review"]
surface = "workflow"

[rules.workflow]
persistent_facts = ["file:{project-root}/docs/memory.md"]
```

A second rule with `surface = "agent"`, `[rules.agent]` and the agents' names
(`bmad-agent-dev`, `bmad-agent-po`, …) gives it to the agents too. Memories about beads or the
bridge can go. Commit.

### 7. Install bmad-lanes

```bash
npx bmad-lanes install
```

It writes the ticket-gate workflow (`.github/workflows/lanes-gate.yml`), `.lanes/lanes`, and its
sections of `AGENTS.md`, `_bmad/custom/rules.toml`, `.gitattributes` and `.gitignore`, and puts
the pre-push guard in this clone's git folder. A rules file of your own keeps its rules; the
bmad-lanes section goes beside them.

Read its notes. If it says CLAUDE.md does not import AGENTS.md, the Lanes section does not reach
Claude Code. Add `@AGENTS.md` to CLAUDE.md, or, if AGENTS.md is too large to load in every
session, a line telling Claude to read its Lanes section before claiming, building or landing.
Add bmad-lanes' entries to `SECURITY.md` if it lists what runs without asking: the guard, the
rules, `.lanes/lanes` and the gate. Commit.

Nothing reads the new plan from `origin/main` yet, so `.lanes/lanes ready` fails until step 8
lands it ("BMAD 7 is not installed in … no `_bmad/method/scripts/tickets.py`").

### 8. Land it

Push the branch and open its pull request. The ticket gate fails on this one pull request, with
the same "BMAD 7 is not installed" message: the gate reads the plan with BMAD's code from `main`,
and `main` has none yet. Nothing requires the check yet, so the owner merges as usual.

Once the workflow is on main, make the gate a required check, with your own checks beside it:

```bash
npx bmad-lanes protect --require-check <your tests' check name>
```

### 9. After it lands

In every other clone of the project:

```bash
git config --unset core.hooksPath
git switch main && git pull
rm -rf .beads .beads.gate.lock .template-update     # and any removed module's runtime folders
npx bmad-lanes install                              # changes no file; adds this clone's guard
```

The last line matters: the guard lives in each clone's git folder, so a fresh pull does not bring
it. `npx bmad-lanes lane <name>` installs it too.

BMAD's active initiative is personal configuration (`_bmad/custom/config.user.toml`, not
committed). With one initiative there is nothing to set: `tickets.py` and lanes use the only one.
With several, set it in each clone (ask your agent for `bmad`, "which initiative is active").

Then remove beads' data from the shared remote, and the canary's switch if you had turned it on:

```bash
git push origin --delete refs/dolt/data
gh variable delete UPSTREAM_CANARY      # only if you set it
```
