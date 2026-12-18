# Upgrading

What to do when a bmad-lanes release asks for more than `npx bmad-lanes update`. The newest
release comes first.

## v1.0.0: from bmad-beads-template v0.5 to bmad-lanes

v1 is not a template release, and v0's template updater (`update_from_template.py`,
`/update-template`) does not see it. v1 replaces the template. BMAD 6 becomes BMAD 7, whose plan is a ticket tree instead of
`epics.md` and `sprint-status.yaml`. beads, Dolt and the bridge are removed. bmad-lanes adds
claims, readiness read from `origin/main`, and landing through pull requests; why is in
[ADR 0001](docs/adr/0001-bmad-lanes-v1-architecture.md). The whole upgrade is one branch and one
pull request, made from one clone.

These steps were rehearsed on 2026-12-15 in a throwaway copy of a v0.5.0 project: BMAD 6.10,
bd 1.4.0, 6 epics and 42 stories, 36 of them done. BMAD's own migration (step 5) was the long
part, about 35 minutes of agent time. A second rehearsal, on 2026-12-17 and 18, took a larger
v0.5.0 project to bmad-lanes 1.1.2: BMAD 6.12.4, 18 epics and 203 stories, 8 of them done, and
70 open beads that were not stories.

A project made from a release older than v0.5 can start here too, without v0's updater:
`remove-v0` knows every file any v0 release shipped, and its dry run on v0.3.1 as shipped listed
each one for removal. No project older than v0.5.0 has been taken through every step yet.

### Before you start

- Node 22.18 or later, `uv` and `git`, and `bd` still installed for step 3.
- A coding agent that runs BMAD skills, such as Claude Code. BMAD 7's setup and its v6
  migration are carried out by the agent, and they ask you questions along the way.
- No work in progress. BMAD's migration asks to finish a story in progress or in review in v6
  first, which is the easier path. A bead of another type in progress, such as a chore, is work
  under way too. Land or close every branch that holds work.
- No uncommitted work in the clone you upgrade from.
- No open pull request that changes `bmad-beads-bridge.yml` or `upstream-canary.yml`, such as
  Dependabot's action bumps. Step 3 removes both files, so merging one first gives the upgrade
  branch a modify/delete conflict. Close them instead.
- Main must not require the bridge's check. List the checks main's rulesets require:

  ```bash
  gh api repos/<owner>/<repo>/rules/branches/main \
    --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'
  ```

  If `test` is among them and the bridge's workflow, "bridge tests", is what reports it, take it
  out in the repository's Settings › Rules. Step 3 removes that workflow, so nothing reports
  `test` again and no pull request could merge, this one included. Classic branch protection is
  listed apart, at `repos/<owner>/<repo>/branches/main/protection`.

What does not carry over: the beads database itself (closed issues, history, Dolt branches),
v0's template updater, and BMAD 6 modules that are not part of BMAD's core. Step 3 keeps an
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
memories, six of them recorded rulings. The second had 70 and 20, and some of its beads held
stories back. Step 3 archives both and lists them; step 6 moves them.

### 3. Take v0 out: `npx bmad-lanes remove-v0`

```bash
npx bmad-lanes remove-v0 --dry-run     # what it would do; changes nothing
npx bmad-lanes remove-v0
```

It refuses unless the tree is clean and the branch is not one that pushes to main. Then, in order:

- It archives beads with `bd export --include-memories` to `../<project>-beads-<date>.jsonl`,
  outside the repository (`--archive <file>` picks the place, and uses a file that is already
  there), and prints the open beads that are not stories and the memories' names. If the export
  fails, it changes nothing.
- It turns beads' git hooks off (`core.hooksPath`) in this clone.
- It removes v0's machinery: `.beads/`, the bridge and its tests, `bootstrap.sh`, the template
  updater, `new_project.py`, the bridge and canary workflows, `.template-version`, v0's
  `UPGRADING.md` and `docs/BLUEPRINT.md`.
- It removes `AGENTS.md`, `Taskfile.yml` and v0's ten `_bmad/custom/` overrides only where a file
  is exactly a version v0 shipped. An edited one is listed for you, never removed.
- It strips the block `bd setup` wrote into CLAUDE.md and AGENTS.md, and bd's hook and the bridge's
  and bd's permissions from `.claude/settings.json`.
- It deletes the untracked beads database, once archived, and v0's other untracked leftovers.

It stages the removals and commits nothing. What it lists for you:

- Edited `_bmad/custom/` overrides. Keep only your own lines, in a file that holds nothing of
  v0's. BMAD 7 appends lists from each layer but replaces single values, so a v0 `on_complete`
  left in `bmad-build-auto.toml` would replace the one bmad-lanes adds: the build would run
  beads' sync instead of landing. Step 4 checks what you keep against BMAD 7.
- An edited `AGENTS.md`: remove v0's section, "Agent operating protocol — BMAD × beads", from the
  line it names to the end, after moving any lines of your own out of it.
- Every other line that still mentions beads or the bridge, usually in `.gitignore`,
  `SECURITY.md`'s "What runs without asking", `.github/pull_request_template.md` and `README.md`.

Review with `git diff --cached`, make those edits, and commit.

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

Check that `_bmad/method/scripts/tickets.py` is there once setup is done. The installer alone puts
BMAD's `tickets.py` only in `.claude/skills/bmod-method/scripts/`; setup writes
`_bmad/method/`, which is where bmad-lanes reads it.

Then check each override you kept in step 3 against BMAD 7, which dropped some of BMAD 6's keys
and skills:

```bash
uv run --quiet _bmad/scripts/resolve_customization.py --skill "$PWD/.claude/skills/<skill>" \
  --project-root "$PWD" --check
```

It exits 1 on a key the skill does not expose. BMAD 6's `[[workflow.review_layers]]` is one: in
`bmad-build`, `bmad-build-auto` and `bmad-code-review`, a reviewer of your own becomes a table in
`[[workflow.quick_lenses]]`, `[[workflow.thorough_lenses]]` or both, with the same `id`, `name`
and `instruction`. BMAD adds it to its own lenses. An override named for a skill BMAD 7 retired is
never read, and `--check` cannot see it: of v0's ten, those for `bmad-architecture`,
`bmad-correct-course`, `bmad-create-epics-and-stories`, `bmad-prd`, `bmad-product-brief` and
`bmad-sprint-planning` have no skill in 7.2.1. Move their lines to the skill that took over the
work. For `bmad-architecture` that is the agent `bmad-agent-architect`, which takes
`persistent_facts` and `activation_steps_append` under `[agent]`, not `[workflow]`.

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
Tests can read planning files too: in the second rehearsal, a test read the UX design's
`DESIGN.md` by its old path. Run the project's own checks once the references are fixed.

### 6. Bring beads' open work and memories across

For each open bead in step 3's list that is still this project's work, add a backlog entry with BMAD's
own tool. It reads one JSON object on standard input:

```bash
printf '%s\n' '{"type": "story", "title": "…", "description": "…", "notes": ["From bead <id>"]}' \
  | uv run _bmad/method/scripts/tickets.py add _bmad-output/backlog
```

Use `printf`, not `echo`: zsh's `echo` turns a `\n` inside the JSON into a line break, and
`tickets.py` refuses the result. `type` is `story`, `bug` or `spike`. A bead that needs a
person's decision before work starts gets `"plan_checkpoint": true`. Planning work fits better as
a line in the initiative's Notes. Leave out beads the upgrade made obsolete; they stay in the
archive.

Backlog entries are not in the active initiative, so plain `.lanes/lanes ready` does not list
them. `.lanes/lanes ready --initiative backlog` does, and `claim <id> --initiative backlog`
claims one. The Lanes section bmad-lanes writes into AGENTS.md tells agents so.

A bead that is not a story could hold stories back: a `gate` bead waiting on a person's decision,
or an ordinary task. The migration carries only the plan's own order (`after`), so BMAD 7 offers
those stories as ready. List them from step 3's archive:

```bash
uv run --no-project python - ../<project>-beads-<date>.jsonl <<'EOF'
import json, sys
beads = {}
for line in open(sys.argv[1]):
    b = json.loads(line)
    if b.get("_type") == "issue":
        beads[b["id"]] = b
def labels(b):
    return b.get("labels") or []
for s in beads.values():
    if "story" not in labels(s) or s["status"] == "closed":
        continue
    for d in s.get("dependencies") or []:
        b = beads.get(d["depends_on_id"])
        if d["type"] == "blocks" and b and b["status"] != "closed" \
                and "story" not in labels(b) and "epic-gate" not in labels(b):
            print(b["id"], b["issue_type"], "holds", s["title"].split(":")[0])
EOF
```

It prints a line for each open bead and each story it holds back, such as `my-project-fx5 gate
holds Story 1.7`. It leaves out the bridge's "Epic N complete" markers: in the second rehearsal
the migrated plan already kept each epic waiting on the one before. In that rehearsal, five gates
and two tasks held back 23 stories. Check each story's ref with `uv run
_bmad/method/scripts/tickets.py find <ref>`, then mark it:

```bash
uv run _bmad/method/scripts/tickets.py mark <ref> blocked --blocked "<what it waits on> (bead <id>)"
```

`tickets.py next` then lists the story as blocked, with its reason, and lanes does not offer it.
`tickets.py status` counts it as in progress. Add any note first: `tickets.py note` refuses a
ticket that has a plan or a status, and the mark gives it both. When the wait is over, delete the
plan the mark made, which holds only frontmatter, and the ticket is as it was. Marking it `draft`
instead leaves that plan behind, and `bmad-build` takes a `draft` plan for started work and asks
to resume it. The bead itself goes where the others do: a backlog entry, a decision record, or
the archive.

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
and `main` has none yet. Nothing requires the check yet, so the owner merges as usual. In
bmad-lanes 1.1.1 and earlier the gate went on failing every later pull request, on the
migration's own folder, `_bmad-output/migration-v6-v7/`. 1.1.2 fixed that: if step 7 installed an
earlier release, run `npx bmad-lanes update` on the branch before you push.

Once the workflow is on main, make the gate a required check, with your own checks beside it:

```bash
npx bmad-lanes protect --require-check <your tests' check name>
```

GitHub allows this on a public repository, or on a private one with GitHub Pro, Team or Enterprise
Cloud. On GitHub Free, `protect` on a private repository fails with GitHub's 403, and the gate
stays a check that reports without blocking a merge.

A ruleset you made yourself stays in force beside the one `protect` makes. GitHub applies the
rules of both, and where the two set the same rule differently, the stricter one wins. If yours
asks for an approving review and `protect`'s does not, reviews are still required.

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
