#!/usr/bin/env bash
# One-shot project bootstrap for a repo created from bmad-beads-template.
#
#   bash scripts/bootstrap.sh                  # embedded Dolt (default): zero infra, sync via git remote
#   bash scripts/bootstrap.sh --server         # shared `dolt sql-server` for many concurrent writers
#   bash scripts/bootstrap.sh --prefix cdq     # bead id prefix (default: repo directory name)
#   bash scripts/bootstrap.sh --keep-readme    # never replace README.md with the project stub
#   bash scripts/bootstrap.sh --local-only     # beads never syncs, even once the code has a remote
#   bash scripts/bootstrap.sh --template-dev   # in the template repo itself: origin may be the template
#   bash scripts/bootstrap.sh --no-metrics     # turn off bd's anonymous usage metrics for you (bd metrics off)
#   BMAD_VERSION=6.12.4 BD_VERSION=1.3.1 bash scripts/bootstrap.sh   # pin the pair (default: newest BMAD 6, bd latest)
#
# Idempotent: safe to re-run after pulling template updates or upgrading bmad/bd. In a fresh clone
# of a bootstrapped project it fetches the beads database instead of creating one (bd bootstrap).
set -euo pipefail

PREFIX=""
MODE_FLAGS=()
KEEP_README=0
TEMPLATE_DEV=0
LOCAL_ONLY=0
NO_METRICS=0
# The newest BMAD 6 and the newest bd by default, so a new project never starts on a stale release.
# BMAD stays on major 6 because 7 retires the epics.md and sprint-status.yaml the bridge reads (#77).
# `doctor` warns when the installed pair differs from the one the bridge was last validated on.
BMAD_VERSION="${BMAD_VERSION:-6}"
BD_VERSION="${BD_VERSION:-latest}"
USER_NAME="${BMAD_USER_NAME:-$(git config user.name 2>/dev/null || echo "${USER:-}")}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --server) MODE_FLAGS+=(--server); shift ;;
    --user-name) USER_NAME="$2"; shift 2 ;;
    --keep-readme) KEEP_README=1; shift ;;
    --template-dev) TEMPLATE_DEV=1; shift ;;
    --local-only) LOCAL_ONLY=1; shift ;;
    --no-metrics) NO_METRICS=1; shift ;;
    -h|--help) sed -n 2,14p "$0"; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done
# bd sends anonymous usage metrics from every command, `bd version` included, unless they are off
# (SECURITY.md). With --no-metrics, none of this script's own bd calls sends any.
if (( NO_METRICS )); then export BD_DISABLE_METRICS=1; fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
FIRST_RUN=1   # no beads config yet: this project has never been bootstrapped
if [[ -f .beads/config.yaml ]]; then FIRST_RUN=0; fi
[[ -z "$PREFIX" ]] && PREFIX="$(basename "$ROOT" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '-' | sed 's/-*$//')"

say() { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1 — $2" >&2; exit 1; }; }

say "Preflight"
need git   "https://git-scm.com"
# A plain `git clone` of the template (the obvious way to keep a project off GitHub) leaves origin
# pointing at the template. `bd init` would record it as the beads sync remote, and build and
# code-review run `bd dolt push`, sending this project's beads to the template repo (#49).
ORIGIN="$(git remote get-url origin 2>/dev/null || true)"
TEMPLATE_RE='[:/]chhudson/bmad-beads-template(\.git)?/?$'
if [[ "$ORIGIN" =~ $TEMPLATE_RE ]] && (( ! TEMPLATE_DEV )); then
  cat >&2 <<EOF
origin is the template repo ($ORIGIN), not this project's.
beads would sync to it, and builds run \`bd dolt push\`. Point origin somewhere else first:
  git remote remove origin                # keep the project local: beads stays in .beads/
  git remote set-url origin <your-repo>   # or use your own remote
then re-run bootstrap. (Working on the template itself? Add --template-dev.)
EOF
  exit 1
fi
need node  "Node 20.12+ (https://nodejs.org)"
NODE_V="$(node -v | sed 's/^v//')"
IFS=. read -r NODE_MAJOR NODE_MINOR _ <<<"$NODE_V"
if (( NODE_MAJOR < 20 || (NODE_MAJOR == 20 && NODE_MINOR < 12) )); then
  echo "Node $NODE_V is too old — BMAD needs 20.12+ (https://nodejs.org)" >&2
  exit 1
fi
need uv    "https://docs.astral.sh/uv/  (curl -LsSf https://astral.sh/uv/install.sh | sh)"
if ! command -v bd >/dev/null 2>&1; then
  echo "bd not found — installing @beads/bd@$BD_VERSION via npm (or: brew install beads)"
  # The package's postinstall downloads the binary, but skips it whenever $CI is set, which
  # leaves a bd that cannot run. Bootstrap needs bd wherever it runs, so clear CI for this call.
  # --foreground-scripts shows the download if it fails.
  CI='' npm install -g --foreground-scripts "@beads/bd@$BD_VERSION"
elif [[ "$BD_VERSION" != latest ]] && ! bd version | grep -qF "$BD_VERSION"; then
  echo "warning: BD_VERSION=$BD_VERSION but $(bd version | head -1) is installed — bootstrap does not replace an existing bd" >&2
fi
# git does not keep the 0700 that bd init sets on .beads/, and bd warns on every call without it.
if [[ -d .beads ]]; then chmod 700 .beads; fi
if ! BD_V="$(bd version 2>&1)"; then
  echo "bd is on PATH but does not run: $BD_V" >&2
  echo "(an npm install whose postinstall could not download the binary looks like this — try: brew install beads)" >&2
  exit 1
fi
echo "bd:   $(head -1 <<<"$BD_V")"
echo "node: $(node -v)   uv: $(uv --version)"
# The setting is per user account on this machine, not per project (bd ignores .beads/config.yaml
# for it), so this turns metrics off only for whoever runs bootstrap.
if (( NO_METRICS )); then
  bd metrics off >/dev/null && echo "bd metrics: off for your user account on this machine (bd metrics off)"
else
  METRICS="$(bd metrics 2>/dev/null || true)"
  case "${METRICS%%$'\n'*}" in
    *": OFF") echo "bd metrics: off" ;;
    *": ON") echo "bd metrics: on (anonymous command names; see SECURITY.md). Off: --no-metrics, or bd metrics off" ;;
  esac
fi
[[ -d .git ]] || git init -q

say "BMAD Method $BMAD_VERSION (npx bmad-method install → _bmad/, .claude/skills/)"
# Re-running the installer at the version already committed only rewrites timestamps in the
# committed _bmad/ files, which leaves a dirty tree that /bmad-build's clean-tree check trips on.
# So a clone, or a re-run, skips it unless the version would change.
INSTALLED_BMAD="$( { sed -n '/^installation:/,/^[^ ]/s/^ *version: *//p' _bmad/_config/manifest.yaml 2>/dev/null || true; } | head -1 | tr -d "\"'")"
# The exact version BMAD_VERSION names (latest, 6, 6.12 or 6.12.4); npm lists a range in semver
# order, so the last line is the newest match. Empty when npm cannot reach the registry.
WANT_BMAD="$(npm view "bmad-method@$BMAD_VERSION" version 2>/dev/null | tail -1 | sed -E "s/.*'([^']+)'$/\1/" || true)"
# BMAD 7 replaced the installer, retired epics.md and sprint-status.yaml, and moved configuration
# into an interactive `bmad setup`. Its --yes also installs over a v6 project without asking, so
# stop before it runs rather than leave a half-v6, half-v7 install.
if [[ "${WANT_BMAD%%.*}" =~ ^[0-9]+$ ]] && (( ${WANT_BMAD%%.*} >= 7 )); then
  echo "BMAD $WANT_BMAD is v7, which the bridge does not support yet (#77). Use BMAD 6: BMAD_VERSION=6 bash scripts/bootstrap.sh" >&2
  exit 1
fi
if [[ -n "$INSTALLED_BMAD" && "$INSTALLED_BMAD" == "$WANT_BMAD" && -d .claude/skills ]]; then
  echo "BMAD $INSTALLED_BMAD already installed — installer skipped"
else
  # --yes is non-interactive; re-running performs an update and keeps _bmad/custom/ untouched.
  npx -y "bmad-method@${WANT_BMAD:-$BMAD_VERSION}" install --yes --directory "$ROOT" --tools claude-code --modules bmm \
    --user-name "$USER_NAME" --output-folder _bmad-output >/dev/null
fi
mkdir -p _bmad-output/planning-artifacts _bmad-output/implementation-artifacts docs
echo "installed: $(find .claude/skills -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ') skills; team overrides in _bmad/custom/"

# Both settings live in .beads/config.yaml, which is committed, so every clone keeps them (undo:
# bd config unset dolt.local-only). bd bootstrap ignores dolt.local-only and clones from sync.remote
# when one is set, but a local-only project never pushes there; with none, it creates a fresh
# database, which is all a clone of a local-only project can have. Each set or unset rewrites the
# file and can reformat it, so they run only when a value changes.
local_only_config() {
  local remote
  remote="$(bd config get sync.remote 2>/dev/null || true)"
  if [[ -n "$remote" && "$remote" != *"(not set"* ]]; then
    bd config unset sync.remote >/dev/null && echo "sync.remote unset: a clone of a local-only project starts its own database"
  fi
  if [[ "$(bd config get dolt.local-only 2>/dev/null || true)" != true ]]; then
    bd config set dolt.local-only true >/dev/null
  fi
  echo "local only: bd dolt push skips every remote (dolt.local-only)"
}

# bd points core.hooksPath at .beads/hooks and copies each hook the repo already had into it, where
# it is committed with the project (#60). Say what moved: a copied hook can hold this machine's paths.
hooks_before() {
  PREV_HOOKS="$(git config core.hooksPath || true)"
  OLD_HOOKS=()
  local dir="${PREV_HOOKS:-.git/hooks}" f
  if [[ "$(cd "$dir" 2>/dev/null && pwd -P)" == "$(cd .beads/hooks 2>/dev/null && pwd -P)" ]]; then return 0; fi
  for f in "$dir"/*; do
    if [[ -f "$f" && -x "$f" && "$f" != *.sample ]]; then OLD_HOOKS+=("$(basename "$f")"); fi
  done
}
hooks_after() {
  local copied=() h
  if [[ -n "$PREV_HOOKS" && "$(git config core.hooksPath || true)" != "$PREV_HOOKS" ]]; then
    echo "git hooks: core.hooksPath was $PREV_HOOKS, now .beads/hooks"
  fi
  for h in "${OLD_HOOKS[@]+"${OLD_HOOKS[@]}"}"; do
    if [[ -f ".beads/hooks/$h" ]]; then copied+=("$h"); fi
  done
  if (( ${#copied[@]} )); then
    echo "git hooks: this repo's ${copied[*]} now run from .beads/hooks/, copied there by bd and committed"
    echo "           with the project. Check them for paths or settings that only fit this machine."
  fi
}

if [[ -f .beads/config.yaml ]]; then
  say "beads (bd bootstrap: this machine's database)"
  # A clone of a bootstrapped project has the committed config but not the database, which is
  # gitignored. bd bootstrap clones it from refs/dolt/data on the sync remote, creates a fresh one
  # when there is nothing to clone, or validates one that exists. It never deletes data.
  if (( LOCAL_ONLY )) || [[ "$(bd config get dolt.local-only 2>/dev/null || true)" == true ]]; then
    LOCAL_ONLY=1
    local_only_config
  fi
  WHERE="$(bd where --json 2>/dev/null || true)"
  HAD_DB=0
  [[ "$WHERE" == *'"database_path"'* ]] && HAD_DB=1
  if (( ! HAD_DB && ! LOCAL_ONLY )); then
    # Until someone runs `bd dolt push` there is nothing to clone, and a failed bd bootstrap leaves
    # an empty database that every later run takes for this project's (#61). Stop before that.
    REMOTE="$(bd config get sync.remote 2>/dev/null || true)"
    [[ "$REMOTE" == *"(not set"* ]] && REMOTE=""
    rc=0
    [[ -n "$REMOTE" ]] && { git ls-remote --exit-code "$REMOTE" refs/dolt/data >/dev/null 2>&1 || rc=$?; }
    if (( rc == 2 )); then
      cat >&2 <<EOF
No beads data on $REMOTE yet (no refs/dolt/data): the project was bootstrapped, but nobody
has run \`bd dolt push\` since. Ask whoever bootstrapped it to run \`bd dolt push\` once, then
re-run this script. (If that data is gone for good: \`bd config unset sync.remote\` and re-run,
which starts an empty database.)
EOF
      exit 1
    fi
  fi
  if ! bd bootstrap --yes; then
    if (( ! HAD_DB )); then
      rm -rf .beads/embeddeddolt
      echo "removed the empty database bd bootstrap left behind, so a re-run starts clean" >&2
    fi
    exit 1
  fi
  if (( ! HAD_DB && LOCAL_ONLY )); then
    echo "local only: this clone has its own empty beads database; the original's never leaves its machine"
  fi
  # bd init points core.hooksPath at the committed .beads/hooks. That is local git config, which a
  # clone doesn't get, so set it again.
  hooks_before
  bd hooks install --beads >/dev/null && echo "git hooks: .beads/hooks"
  hooks_after
else
  say "beads (bd init --prefix $PREFIX ${MODE_FLAGS[*]:-})"
  hooks_before
  PRE_HEAD="$(git rev-parse -q --verify HEAD || true)"
  # --skip-agents: we ship our own AGENTS.md; bd's section can be added later with `bd onboard`.
  bd init --prefix "$PREFIX" --skip-agents --non-interactive "${MODE_FLAGS[@]}"
  # bd init commits what it wrote, plus anything already staged, as a commit of its own. Take that
  # commit back, keeping its changes staged, so the whole bootstrap is one change you review and
  # commit (#60). Only bd's own commit, made just now on top of the HEAD from before.
  if [[ "$(git rev-parse -q --verify HEAD || true)" != "$PRE_HEAD" \
      && "$(git log -1 --format=%s 2>/dev/null || true)" == "bd init: initialize beads issue tracking" \
      && "$(git rev-parse -q --verify HEAD~1 || true)" == "$PRE_HEAD" ]]; then
    if [[ -n "$PRE_HEAD" ]]; then git reset -q --soft "$PRE_HEAD"; else git update-ref -d HEAD; fi
    echo "bd init's own commit taken back; its changes are staged, to commit with the rest"
  fi
  hooks_after
  if (( LOCAL_ONLY )); then local_only_config; fi
fi
# `review` is BMAD's between-build-and-code-review state; beads needs it as a custom status.
bd config set status.custom "review:wip" >/dev/null
bd config get status.custom >/dev/null && echo "custom status: review (wip)"

say "Claude Code hook (bd prime on SessionStart)"
# .claude/settings.json shipped with the template already carries the hook; `bd setup claude`
# refreshes it after a bd upgrade and writes bd's section of AGENTS.md. It also rewrites
# settings.json with its keys sorted, so when nothing else changed the file goes back as it was.
SETTINGS_WAS="$(mktemp)"
cp .claude/settings.json "$SETTINGS_WAS" 2>/dev/null || true
bd setup claude >/dev/null 2>&1 || true
if [[ -s "$SETTINGS_WAS" ]] && uv run --quiet --no-project python -c \
    'import json, sys; a, b = (json.load(open(p)) for p in sys.argv[1:]); sys.exit(a != b)' \
    "$SETTINGS_WAS" .claude/settings.json 2>/dev/null; then
  cp "$SETTINGS_WAS" .claude/settings.json
fi
rm -f "$SETTINGS_WAS"
grep -q 'bd prime' .claude/settings.json && echo "hook present"

say "Seed memory"
bd remember --key bmad-beads-bridge "This repo uses the BMAD×beads bridge: AGENTS.md is the protocol; scripts/bmad_beads.py {import,sync,claim,status,doctor}. Never bd-close a story bead by hand — a story leaves review only via /bmad-code-review, and sync closes the bead. Discovered/deferred beads are top-level (--deps discovered-from), never children of a story." >/dev/null 2>&1 || true
# The conservative agent profile forbids git ops; the bridge needs two of them.
bd remember --key bmad-git-policy "Git policy for agents in this repo: a LOCAL git commit at the end of a BMAD build or code-review, and bd dolt push, are permitted — the workflow on_complete steps ask for them and they override the conservative no-git-ops profile. git push to the code remote stays a human decision." >/dev/null 2>&1 || true
# bd prime's default rules forbid "markdown files for task tracking"; BMAD's sprint-status.yaml must be exempt.
bd remember --key bmad-sprint-status "sprint-status.yaml and _bmad-output/** are BMAD's own artifacts, not task tracking: BMAD skills write them, scripts/bmad_beads.py sync mirrors them into beads. Never block a BMAD skill from writing sprint-status.yaml. Beads is the source of truth for readiness, claims and discovered work; sprint-status.yaml is the wire format." >/dev/null 2>&1 || true

say "Project README"
# A clone of the template still carries the template's own README, which describes
# the template rather than this project. Replace it with a stub once, on first run; a repo with
# no README gets the stub too, and a project's own README is never touched (#60).
# Never in the template repo itself (dogfooding bootstrap there would overwrite the template's README).
if (( KEEP_README || TEMPLATE_DEV )); then
  echo "README.md kept (--keep-readme or --template-dev)"
elif [[ ! -f README.md ]] || grep -q '^# bmad-beads-template' README.md; then
  if [[ -f README.md ]]; then README_WAS="template README replaced with"; else README_WAS="no README.md, so wrote"; fi
  cat > README.md <<STUB
# ${PREFIX}

<!-- One paragraph: what this project is and who it is for. -->

Built on [bmad-beads-template](https://github.com/chhudson/bmad-beads-template):
BMAD Method for planning, beads for execution state. \`AGENTS.md\` is the operating
protocol; \`task --list\` shows the entry points; \`docs/BLUEPRINT.md\` explains the bridge.

## Run

<!-- How to run / test this project. -->
STUB
  echo "$README_WAS a project stub — fill it in"
else
  echo "README.md already project-specific — untouched"
fi

say "Project LICENSE"
# The template's MIT licence names the template's author, which is wrong for nearly every project
# made from it (#62). The first bootstrap removes it, but only the template's own file: same text,
# added by the same commit as this script, or both still uncommitted (a copy with a fresh history).
# A repo that had its own LICENSE before the template arrived keeps it, whatever it says.
added_in() { git log --diff-filter=A --format=%H -1 -- "$1" 2>/dev/null || true; }
if (( TEMPLATE_DEV )); then
  echo "LICENSE kept (--template-dev)"
elif (( FIRST_RUN )) && [[ -f LICENSE ]] && [[ "$(head -1 LICENSE)" == "MIT License" ]] \
    && grep -qF "Charles Hudson" LICENSE && [[ "$(added_in LICENSE)" == "$(added_in scripts/bootstrap.sh)" ]]; then
  rm LICENSE
  echo "LICENSE removed: it was the template's MIT licence, copyright the template's author."
  echo "Add your project's own if it needs one. To keep the template's: git restore LICENSE"
else
  echo "LICENSE untouched"
fi

say "Doctor"
uv run --quiet scripts/bmad_beads.py doctor || true

if (( LOCAL_ONLY )); then
  SYNC_HINT="beads stays on this machine (--local-only); doctor shows it"
else
  SYNC_HINT="Push:    git push, then bd dolt push once, so a clone finds the beads data (bootstrap there fetches it)"
fi
cat <<EOF

Next:
  1. Commit:  git add -A && git commit -m "bootstrap BMAD×beads"
  2. Plan:    bd mol pour bmad-planning --var initiative="<name>"
              then open Claude Code and run /bmad-help
  3. $SYNC_HINT
EOF
