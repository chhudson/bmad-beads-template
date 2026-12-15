# bmad-beads-template

A GitHub template repo that wires **[BMAD Method v6](https://github.com/bmad-code-org/BMAD-METHOD)**
(ideation → PRD → architecture → epics) to **[beads](https://github.com/gastownhall/beads)**
(a Dolt-backed dependency graph and memory for coding agents), so a long-running project keeps
its *thinking* in BMAD's documents and its *execution state* in a graph that agents can query.

Neither tool is forked. BMAD is extended only through its sanctioned `_bmad/custom/*.toml`
overrides; beads is driven only through `bd --json`. Both upgrade independently.

## Why both

| Need | BMAD alone | beads alone | Together |
|---|---|---|---|
| Decide what to build, explicitly | ✅ brief/PRD/architecture | ✗ | BMAD |
| Stories with acceptance criteria | ✅ `epics.md` | ✗ | BMAD → imported |
| Which story can start *now*, across epics | ✗ (linear order per epic) | ✅ `bd ready` | beads → derived into `sprint-status.yaml` |
| Several people/agents without collisions | ✗ | ✅ `--claim`, hash IDs, Dolt merge | beads |
| Work discovered mid-story, not lost | prose in a spec | ✅ `discovered-from` | beads |
| Context that survives compaction/sessions | re-read documents | ✅ `bd prime`, `bd remember` | beads |
| Unattended per-story build with review | ✅ `bmad-build` / `code-review` | ✗ | BMAD, status mirrored |

The bridge gives every fact exactly one owner (see `AGENTS.md`), which is what keeps this from
becoming two status boards that disagree.

## Quick start

```bash
uv run https://raw.githubusercontent.com/chhudson/bmad-beads-template/v0.5.0/scripts/new_project.py my-project
cd my-project
git add -A && git commit -m "bootstrap BMAD×beads"
git push && bd dolt push          # on GitHub: the code, then the beads database (to refs/dolt/data)
```

`new_project.py` asks where the project goes, and you choose with the arrow keys: your GitHub
account, one of your organizations, or local only, with no GitHub repo. Then it creates a private
repo from the template, clones it into `./my-project`, and runs `scripts/bootstrap.sh` there, which
installs BMAD and beads, wires the hooks and runs doctor. Nothing is committed or pushed.

An organization in the list carries a note when its settings matter for a new repo: when every
member can read or push to it (the org's base permission), or when members can't create private
repos there. Pending invitations aren't listed.

- `my-org/my-project`, `--owner my-org` or `--local` answers the question up front. With no
  terminal to choose in, such as in CI, the script lists the owners it found and stops.
- `--dry-run` prints the commands instead of running them; `--no-bootstrap` stops after the clone.
- Anything after `--` goes to bootstrap: `new_project.py my-project -- --no-metrics`.
- In Claude Code's auto mode, type the line with a leading `!`.

By hand, the GitHub part is
`gh repo create <owner>/my-project --template chhudson/bmad-beads-template --private --clone`, then
`bash scripts/bootstrap.sh` in the clone. Leave out `<owner>/` and the repo goes to your own
account. `gh repo create` with no arguments does show an owner list, but then offers only templates
that owner has, so it can't make a repo in an organization from this one.

The first bootstrap removes the template's `LICENSE` (MIT, with the template author's copyright
line). Add your project's own if it needs one; the updater never touches `LICENSE`.

`bd` sends anonymous usage metrics (command names, bd version, OS) unless you turn them off.
`bootstrap.sh --no-metrics` does that with `bd metrics off`. It's a setting for your user account,
not the project, so everyone on the project decides for themselves; SECURITY.md has the details.

Someone joining the project clones it and runs `bash scripts/bootstrap.sh` too. In a clone it
fetches the beads database with `bd bootstrap` instead of creating one, so it needs that first
`bd dolt push`: until then it stops and says so.

Prerequisites: git, Node ≥ 20.12, [uv](https://docs.astral.sh/uv/), the
[GitHub CLI](https://cli.github.com) (`gh`, logged in) for a project on GitHub, and [Task](https://taskfile.dev)
for the `task …` shortcuts (optional: each task wraps one command you can run directly). `bd` is
installed by the bootstrap if missing (`npm i -g @beads/bd` or `brew install beads`).

Then in Claude Code:

```
/bmad-help                                  # BMAD tells you the next step
bd mol pour bmad-planning --var initiative="my thing"   # optional: planning steps as beads
```

### Keeping a project off GitHub

For a project that should stay on your machine, for example because it holds client data, choose
"Local only" in `new_project.py`, or pass `--local`. It copies the template without its history
and bootstraps with `--local-only`. By hand, that's:

```bash
git clone --depth 1 https://github.com/chhudson/bmad-beads-template my-project
cd my-project
rm -rf .git && git init -q        # drops the template's history and its origin
bash scripts/bootstrap.sh --local-only
git add -A && git commit -m "bootstrap BMAD×beads"
```

Skip the `rm -rf .git` and bootstrap stops: `origin` would still be the template, beads would
record it as its sync remote, and every build ends with `bd dolt push`.

`--local-only` sets beads' `dolt.local-only`, so `bd dolt push` skips every remote, including any
you add later. Without it, a project with no remote is local too, but only until it gets one.
`uv run scripts/bmad_beads.py doctor` shows which of these you have. A clone of a local-only
project gets its own empty beads database when you bootstrap it, since the original's never leaves
its machine.

For a backup, any git remote you control works, not only GitHub. A bare repo on an encrypted
drive, for example:

```bash
git init --bare /Volumes/Backup/my-project.git
git remote add origin /Volumes/Backup/my-project.git
git push -u origin main
bd config unset dolt.local-only    # only if beads should go there too
bd dolt remote add origin git+file:///Volumes/Backup/my-project.git
bd dolt push
```

Push the code first: beads can't push to a repo that has no branch yet.

### Add to an existing repo

For a repo that already has its own history, files and conventions. The updater's `--install`
adds the template's files without overwriting any of the repo's, then bootstrap installs BMAD and
beads. Nothing is committed until you commit.

1. **Commit or stash everything.** The install won't start with uncommitted changes.
2. **Preview, then install**, from the repo root:

   ```bash
   uv run https://raw.githubusercontent.com/chhudson/bmad-beads-template/v0.5.0/scripts/update_from_template.py --install --dry-run
   uv run https://raw.githubusercontent.com/chhudson/bmad-beads-template/v0.5.0/scripts/update_from_template.py --install
   ```

   In Claude Code's auto mode, type each line with a leading `!`. A file the repo doesn't have is
   added; `.claude/settings.json` is merged by key and `.gitignore` as a set of lines. Any other file
   the repo already has, such as `AGENTS.md`, `Taskfile.yml` or `SECURITY.md`, is left exactly as it
   is and listed in `.template-update/<timestamp>/CONFLICTS.md`. `README.md`, `LICENSE` and an
   existing `CLAUDE.md` are never written.
3. **Resolve those files** with `/update-template` (restart Claude Code if it doesn't list the
   command yet). It merges files that do the same job, and asks you about `SECURITY.md` and about
   any file that only shares its name with a template file.
4. **Bootstrap**: `bash scripts/bootstrap.sh`, adding `--local-only` or `--no-metrics` if you want
   them. It writes a README stub only if the repo has none. `bd init` makes a commit of its own,
   which bootstrap takes back, leaving the changes staged. Bootstrap also names the repo's git
   hooks that bd copied into `.beads/hooks/`: they keep running from there, and they are committed
   with the project, so check them for paths that only exist on your machine.
5. **Finish by hand**: the steps the install printed (an `@AGENTS.md` line in your `CLAUDE.md`, and
   your own reporting policy in `SECURITY.md` if it came from the template), then the project facts
   in `CLAUDE.md`.
6. **Review `git status` and `git diff`, then commit it all as one change.** `.template-version`
   records the release, so later updates start from it.

To back out before that commit, run `bash .template-update/<timestamp>/undo.sh`, which restores
or deletes exactly the files the install touched. Then remove what bootstrap added, as
`git status --short` lists it (`_bmad/`, the `bmad-*` skills in `.claude/skills/`, `.beads/`), and
reset `core.hooksPath`: to the old value bootstrap printed, or with `git config --unset
core.hooksPath` if it printed none.

## The loop

```mermaid
flowchart TB
    PB["/bmad-product-brief"] --> PRD["/bmad-prd"]
    PRD --> ARCH["/bmad-architecture"]
    ARCH --> EP["/bmad-create-epics-and-stories<br/>stories carry <b>Depends on:</b> lines"]
    EP -- "bmad_beads.py import" --> G[("beads graph<br/>epic + story beads, blocks edges,<br/>epic milestone gates")]
    G -- "bd ready" --> SYNC["bmad_beads.py sync"]
    SYNC -- "ready-for-dev / backlog derived" --> SS["sprint-status.yaml"]
    EP --> SP["/bmad-sprint-planning"]
    SP --> SS
    SS --> BUILD["/bmad-build story-key<br/>claim guard — halts if blocked or held"]
    BUILD -- "in-progress → review<br/>discovered-from beads" --> SYNC
    BUILD --> CR["/bmad-code-review"]
    CR -- "done ⇒ bead closed<br/>milestone closes ⇒ next epic unblocks" --> SYNC
    SYNC <--> G
```

The skill→bridge arrows are `on_complete` lines in `_bmad/custom/<skill>.toml` running
`scripts/bmad_beads.py`. Run `task status` (or `uv run scripts/bmad_beads.py status`) any time.

### Story lifecycle

```mermaid
stateDiagram-v2
    direction LR
    state "backlog" as b
    state "ready-for-dev" as rfd
    state "in-progress" as ip
    state "review" as rv
    state "done" as d
    [*] --> b : import
    b --> rfd : sync — blockers closed (bd ready)
    rfd --> b : sync — a new blocker appeared
    rfd --> ip : /bmad-build claims the bead
    ip --> rv : build complete
    rv --> ip : code-review leaves patches — claim kept
    rv --> d : code-review passes
    d --> [*] : sync closes the bead — downstream unblocks
```

Status only moves forward, with exactly two sanctioned reversals: `ready-for-dev → backlog`
(a blocker appeared) and `review → in-progress` (code-review sent the story back). Both
directions are mirrored by `sync`; nothing else ever demotes a story. A story bead is never
closed by hand: `sync` closes it from the `done` code-review writes. The one exception is a
story cut in correct-course, closed with `bd close <id> --reason "…"`.

## What's in the template

```
AGENTS.md                      operating protocol for any agent (Claude Code, Codex, humans)
CLAUDE.md                      imports AGENTS.md (@AGENTS.md); project facts go below the line
SECURITY.md                    how to report a vulnerability; what runs without asking (hooks, allowlist, workflows)
LICENSE                        MIT, for the template itself; a project's first bootstrap removes it
.claude/settings.json          SessionStart → bd prime; read-only bd + bridge commands pre-allowed
.claude/commands/update-template.md          /update-template: take a new template release, resolve conflicts
_bmad/custom/*.toml            BMAD overrides: dependency convention, claim-on-start, sync-on-complete
.beads/formulas/bmad-planning.formula.toml   planning phases as a beads molecule
scripts/bmad_beads.py          the bridge: import | sync | claim | status | doctor  (stdlib only)
scripts/test_bmad_beads.py     bridge tests: parser, sprint-status editor, import/sync/claim against a fake bd
scripts/new_project.py         start a project: choose its owner (account, org, or local only), create, clone, bootstrap
scripts/bootstrap.sh           idempotent setup (BMAD_VERSION / BD_VERSION pin the pair)
scripts/canary.py              one story lifecycle against the installed BMAD + bd (weekly in CI)
scripts/update_from_template.py   three-way merge of a newer template release into a project
UPGRADING.md                   per-release steps the updater prints; .template-version records the release
Taskfile.yml                   task status | ready | import | sync | doctor | test | canary | plan | template:update
docs/BLUEPRINT.md              the design: ownership, data flow, failure modes, team modes
docs/references/               vendored standards + library docs; README.md is the manifest (anti-AI-slop shipped)
.github/workflows/bmad-beads-bridge.yml      CI for the BRIDGE only — add your project's own workflow
.github/workflows/upstream-canary.yml        weekly canary on the BMAD + bd bootstrap installs, plus BMAD @latest allowed to fail (opt-in outside the template: UPSTREAM_CANARY=on)
.github/dependabot.yml                       weekly PRs bumping the SHA-pinned actions
```

`_bmad/` (skills, config) and `.beads/` (database) are created by the bootstrap, not shipped —
so the template never pins a stale BMAD or beads version.

## Team modes

- **Default — per-clone embedded Dolt.** Each clone has its own `.beads/embeddeddolt/`;
  `bd dolt push` / `bd dolt pull` sync through the normal git remote under `refs/dolt/data`.
  No infrastructure; conflicts merge at the cell level.
- **Shared server — `scripts/bootstrap.sh --server`.** Points every clone (and every parallel
  agent on one machine) at one `dolt sql-server`. Use when many agents write concurrently;
  embedded mode is single-writer per clone.
- **Local only — `scripts/bootstrap.sh --local-only`.** Beads never leaves the machine, even if
  the code has a remote. See [Keeping a project off GitHub](#keeping-a-project-off-github).

See `docs/BLUEPRINT.md` for the full design and the things that will bite you.

## Updating from the template

A repo made with "Use this template" shares no git history with the template, so it can't
`git pull` a new release. The updater merges each file instead.

### Projects on v0.3.0 or later

Run `/update-template` in Claude Code. It runs the updater, resolves any conflicts, then runs the
tests and `doctor`. Or run the updater yourself:

```bash
uv run scripts/update_from_template.py --dry-run   # what would change
uv run scripts/update_from_template.py             # newest release (or --ref vX.Y.Z)
```

### First update: projects from v0.2.0 or earlier

These projects don't have the updater or `/update-template` yet, so the first run fetches the
updater from the release. It goes straight to the newest release; there's no need to stop at
v0.3.0 on the way.

1. **Commit or stash everything.** The updater won't start with uncommitted changes, which is
   what makes a run fully undoable.
2. **Preview, then run** from the project root:

   ```bash
   uv run https://raw.githubusercontent.com/chhudson/bmad-beads-template/v0.5.0/scripts/update_from_template.py --dry-run
   uv run https://raw.githubusercontent.com/chhudson/bmad-beads-template/v0.5.0/scripts/update_from_template.py
   ```

   In Claude Code's auto mode, Claude can't run a script from a URL itself. Type each line with a
   leading `!` so it runs in the session.

   The first line of output names the release it thinks the project came from, e.g.
   `template: v0.2.0 → v0.5.0 (base guessed: …)`. If a file your team never edited comes up as a
   conflict, that guess is probably wrong: run `bash .template-update/<timestamp>/undo.sh`, then
   run again with `--base <tag or commit>`.
3. **Resolve any conflicts** with `/update-template`, which the run has just added (restart Claude
   Code if it doesn't appear). It keeps both your changes and the template's, then runs the tests
   and `doctor`. No conflicts: skip this step.
4. **Do the manual steps** the run prints from `UPGRADING.md`. For v0.2.0 → v0.5.0:
   - bd 1.3 or newer is required: `brew upgrade beads`.
   - Re-pour any planning molecule created before v0.3.0, or close its remaining steps by hand.
   - In `CLAUDE.md`, replace the line "Read `AGENTS.md` first — …" with `@AGENTS.md`.
   - Replace the reporting section of the new `SECURITY.md` with your project's own policy. If
     `LICENSE` is still the template's MIT licence and that isn't right for the project, delete or
     replace it.
   - Run `uv run scripts/bmad_beads.py sync` and `uv run scripts/bmad_beads.py doctor` once, and
     `bd dolt push` once if nobody has, so a fresh clone can bootstrap.
   - Optional: the upstream canary's weekly run is off in projects (set the repository variable
     `UPSTREAM_CANARY=on` to have it), and `bd metrics off` stops bd's anonymous usage metrics.
5. **Review `git diff`, then commit.** `.template-version` now records the release, so later updates
   start from it and need no guessing.

### What the updater does

It works out which release the project came from (`.template-version`, or by matching files
against every template commit, so a project made from `main` between releases is found too),
then for each file the template changed:

| Your copy | What happens |
|---|---|
| untouched since your release | replaced with the new version |
| customised | three-way merged; your edits are kept. JSON is merged by key, `.gitignore` as a set of lines, and every merged file must still parse |
| customised where the template also changed the same lines | **left exactly as it was.** The base, your and the new versions are saved to `.template-update/<timestamp>/conflicts/` and listed in `CONFLICTS.md`; `/update-template` merges them for you |
| new in the template | added |
| removed from the template, or deleted by you | kept as it is, and reported |

`README.md`, `CLAUDE.md` and `LICENSE` are yours and never touched. To stop updates to a file
you've taken over, list it (or a glob) in `.template-ignore`; the updater then only tells you when
the template changes it. `--skip <glob>` does the same for one run.

It refuses to start with uncommitted changes. Every run leaves `.template-update/<timestamp>/`
with a backup of each file it changed, a `REPORT.md`, and an `undo.sh` that restores exactly those
files and deletes the ones it added. Afterwards it runs the bridge tests and prints the release's
manual steps from `UPGRADING.md`. Review with `git diff`, then commit.

`--install` is the same machinery for a repo that wasn't made from the template, with nothing as
the base: see [Add to an existing repo](#add-to-an-existing-repo).

## Status

Validated against BMAD Method **6.12.4** and beads **1.4.0** (Dec 2026) by the upstream
canary (`scripts/canary.py`): a fresh bootstrap, BMAD's own `sprint_plan.py` writing
`sprint-status.yaml`, then import → claim guard → review → done → milestone cascade, with
BMAD's `validate` accepting the result. The run on 6.12.0 / 1.3.0 (Sep 2026) caught one bd 1.3
change (a bead can only be closed by its assignee), which the bridge now handles. bd 1.4 changed
nothing the bridge reads, but it refuses a database an older bd made until someone migrates it
(see UPGRADING.md); `doctor` fails on that, and the bridge reports it in one line. The full dogfood
cycles, two of them on a real project with a cold agent in round two, ran in Aug 2026 on BMAD
6.11.0 / beads 1.2.2.

`bootstrap.sh` installs the newest BMAD 6 and the newest bd unless you pin them
(`BMAD_VERSION=6.12.4 BD_VERSION=1.4.0 bash scripts/bootstrap.sh`), and `doctor` warns when the
installed pair differs from the validated one. BMAD 7 (Nov 2026) retires `epics.md` and
`sprint-status.yaml`, so bootstrap refuses it until the bridge supports it (#77). The canary
re-runs weekly in CI on the pair bootstrap installs and opens an issue when it fails; a second
job tries BMAD `@latest` and is allowed to fail until the bridge supports BMAD 7 (#79). The bridge reads only the public shapes of
`epics.md`, `sprint-status.yaml`, and `bd --json`; when either tool changes those, the canary,
`scripts/test_bmad_beads.py` and `bmad_beads.py doctor` are where it shows first.

## License

[MIT](LICENSE)
