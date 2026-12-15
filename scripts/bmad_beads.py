#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""
bmad_beads.py — the bridge between BMAD Method (v6.11+) planning artifacts and
beads (bd ≥ 1.3, Dolt-backed).

Ownership contract (one owner per field, no reconciliation logic):

  BMAD owns   : planning artifacts (brief/PRD/architecture/epics.md) and the
                story lifecycle status it writes during build
                (in-progress → review → done).
  beads owns  : the dependency graph, claims/assignees, discovered work,
                cross-session memory (bd prime / bd remember).
  sprint-status.yaml is the wire format between them.
    - `ready-for-dev` / `backlog` for a story is DERIVED from `bd ready`.
    - `in-progress` / `review` / `done` written by BMAD flow INTO beads.
    - statuses this script does not know (e.g. bmad-loop's
      `awaiting-operator`) pass through untouched.

Commands
  import   epics.md  → beads (epics as `epic`, stories as child `task`s,
                              deps from `Depends on:` lines). Idempotent.
  sync     sprint-status.yaml ↔ beads, per the contract above. Idempotent.
  status   one table: story key, bead id, yaml status, bead status, ready.
  claim    guard for /bmad-build: refuse (exit 1) unless the story's bead is
           in `bd ready` and unclaimed; otherwise `bd update --claim` it.
  doctor   preconditions + drift report. Exit 1 on hard failures.

Everything shells out to `bd --json`; no beads internals are touched.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

# ----------------------------------------------------------------------------
# Constants mirrored from BMAD (bmad-sprint-planning/scripts/sprint_plan.py)
# ----------------------------------------------------------------------------
EPIC_RE = re.compile(r"^#{1,3}\s*Epic\s+(\d+)\s*:?\s*(.*?)\s*#*\s*$", re.IGNORECASE)
STORY_RE = re.compile(r"^#{2,4}\s*Story\s+(\d+)\.(\d+[a-z]?)\s*:?\s*(.*?)\s*#*\s*$", re.IGNORECASE)
FENCE_RE = re.compile(r"^\s{0,3}(?:```|~~~)")
# Our own convention (taught to the PM agent via persistent_facts):
#   **Depends on:** 1.3, 2.1        (story-level)
#   **Depends on:** Epic 1          (epic-level)
# The colon is required (inside or after the bold), so prose like "Blocked by 1.1 legal review" is not a dependency.
DEPENDS_RE = re.compile(r"^\**\s*(?:Depends on|Blocked by)\s*\**\s*:\**\s*(.+?)\s*$", re.IGNORECASE)
ACCEPTANCE_RE = re.compile(r"^(?:#{1,6}\s*|\**\s*)Acceptance Criteria", re.IGNORECASE)
STORY_REF_RE = re.compile(r"\b(\d+)\.(\d+[a-z]?)\b")
EPIC_REF_RE = re.compile(r"\bEpic\s+(\d+)\b", re.IGNORECASE)

# BMAD story vocabulary, ranked. Anything else is "unknown" and passes through.
BMAD_RANK = {"backlog": 0, "ready-for-dev": 1, "in-progress": 2, "review": 3, "done": 4}
# BMAD → beads status. `review` is a custom beads status (bootstrap sets `status.custom review:wip`).
BMAD_TO_BD = {"in-progress": "in_progress", "review": "review", "done": "closed"}
BD_RANK = {"open": 0, "in_progress": 2, "review": 3, "closed": 4}
# Statuses beads owns outright: set by hand or by build-auto's on_complete, and with no BMAD
# equivalent. sync never moves a bead out of one, except that `done` in yaml still closes it.
BD_HELD = {"blocked", "deferred"}

# The pair the bridge was last validated on end to end (scripts/canary.py). doctor warns on a
# difference; it does not fail, since the bridge only reads public shapes.
VALIDATED = {"BMAD": "6.12.4", "bd": "1.4.0"}

# The template's own repo. A project whose beads remote is this would publish its beads there on
# every `bd dolt push` (#49); bootstrap.sh refuses such an origin with the same pattern.
TEMPLATE_REPO = re.compile(r"[:/]chhudson/bmad-beads-template(\.git)?/?$", re.I)

META_STORY_KEY = "bmad_story_key"
META_EPIC_KEY = "bmad_epic_key"
META_GATE_KEY = "bmad_epic_gate"  # milestone task "Epic N complete" — tasks can only block tasks, not epics
LABEL_STORY = "story"
LABEL_EPIC = "bmad-epic"


def _slug(text: str, maxlen: int = 60) -> str:
    """Byte-for-byte the same rule sprint_plan.py uses, so keys line up."""
    slug = re.sub(r"[^\w]+", "-", str(text).lower(), flags=re.UNICODE).strip("-")
    slug = slug[:maxlen].strip("-")
    if not slug:
        slug = hashlib.sha256(str(text).encode("utf-8")).hexdigest()[:8]
    return slug


# ----------------------------------------------------------------------------
# Project discovery
# ----------------------------------------------------------------------------
def project_root(start: Path | None = None) -> Path:
    p = (start or Path.cwd()).resolve()
    for cand in [p, *p.parents]:
        if (cand / "_bmad").is_dir() or (cand / ".beads").is_dir() or (cand / ".git").exists():
            return cand
    return p


def bmm_paths(root: Path) -> tuple[Path, Path]:
    """planning_artifacts, implementation_artifacts — from _bmad/bmm/config.yaml, else defaults."""
    planning = root / "_bmad-output" / "planning-artifacts"
    impl = root / "_bmad-output" / "implementation-artifacts"
    cfg = root / "_bmad" / "bmm" / "config.yaml"
    if cfg.exists():
        for line in cfg.read_text(encoding="utf-8").splitlines():
            m = re.match(r"^\s*(planning_artifacts|implementation_artifacts)\s*:\s*[\"']?(.+?)[\"']?\s*$", line)
            if m:
                val = m.group(2).replace("{project-root}", str(root))
                if m.group(1) == "planning_artifacts":
                    planning = Path(val)
                else:
                    impl = Path(val)
    return planning, impl


def find_epics_file(planning: Path) -> Path | None:
    cands = [planning / "epics.md", *sorted(planning.glob("epic-*.md")), *sorted((planning / "epics").glob("*.md"))]
    return next((c for c in cands if c.exists()), None)


# ----------------------------------------------------------------------------
# bd wrapper
# ----------------------------------------------------------------------------
BD_GUARD_MISMATCH = 13  # bd ≥ 1.3: an --if-assignee / --if-status precondition no longer held


class BDError(RuntimeError):
    def __init__(self, msg: str, returncode: int):
        super().__init__(msg)
        self.returncode = returncode


class BDSchemaGate(BDError):
    """bd ≥ 1.4 refused the database: its schema is older than this bd's, and bd no longer migrates
    one without consent (#82). The migration is one-way, so it is the operator's decision. bd says
    as much to agents, so the message must not read as an instruction to run it."""

    def __init__(self, args: tuple[str, ...], current: int, required: int, returncode: int):
        self.current, self.required = current, required
        self.message = (f"beads database is at schema v{current} and this bd needs v{required}; bd no longer "
                        "migrates without consent. The operator decides, not an agent: `bd migrate schema` "
                        "upgrades it one way (older bd releases then refuse it, so every clone that shares it "
                        "needs this bd first), or keep using the bd release that made it")
        super().__init__(f"bd {' '.join(args)} failed: {self.message}", returncode)


# bd 1.4.0 prints the refusal on stderr, as prose by default and as JSON carrying `migrate_consent`
# under --json; the JSON's `error` says the same in other words.
_GATE_TEXT = re.compile(r"schema (?:is at )?v(\d+); this bd (?:release uses schema|requires) v(\d+)")


def schema_gate(output: str) -> tuple[int, int] | None:
    """(current, required) schema versions when bd refused the database for want of consent to
    migrate it, else None."""
    try:
        data = json.loads(output)
    except json.JSONDecodeError:
        data = None
    consent = data.get("migrate_consent") if isinstance(data, dict) else None
    if isinstance(consent, dict):
        cur, req = consent.get("current_version"), consent.get("required_version")
        if isinstance(cur, int) and isinstance(req, int):
            return cur, req
    m = _GATE_TEXT.search(output)
    return (int(m[1]), int(m[2])) if m else None


class BD:
    def __init__(self, cwd: Path, dry_run: bool = False, verbose: bool = False, actor: str | None = None):
        self.cwd, self.dry_run, self.verbose, self.actor = cwd, dry_run, verbose, actor
        self.env = {**os.environ, "BD_NON_INTERACTIVE": "1"}

    def run(self, *args: str, json_out: bool = True, mutating: bool = False, actor: str | None = None) -> object:
        cmd = ["bd", *args]
        if actor or self.actor:
            cmd += ["--actor", actor or self.actor]
        if json_out:
            cmd.append("--json")
        if self.verbose or (self.dry_run and mutating):
            print(("  [dry-run] " if self.dry_run and mutating else "  $ ") + " ".join(_q(a) for a in cmd))
        if self.dry_run and mutating:
            return None
        res = subprocess.run(cmd, cwd=self.cwd, env=self.env, capture_output=True, text=True)
        if res.returncode != 0:
            gate = schema_gate(res.stderr) or schema_gate(res.stdout)
            if gate:
                raise BDSchemaGate(args, *gate, res.returncode)
            raise BDError(f"bd {' '.join(args)} failed: {res.stderr.strip() or res.stdout.strip()}", res.returncode)
        if not json_out:
            return res.stdout
        out = res.stdout.strip()
        if not out:
            return None
        try:
            data = json.loads(out)
        except json.JSONDecodeError:
            raise BDError(f"bd {' '.join(args)} printed non-JSON output: {out.splitlines()[0][:200]}", res.returncode) from None
        # Tolerate the v2 envelope ({"schema_version":1,"data":...}) announced for beads 2.0.
        if isinstance(data, dict) and "data" in data and "schema_version" in data:
            data = data["data"]
        return data

    # --- queries ---
    def list(self, **filters: str) -> list[dict]:
        args = ["list", "-n", "0"]
        for k, v in filters.items():
            args += [f"--{k.replace('_', '-')}", v]
        return self.run(*args) or []

    def ready_ids(self) -> set[str]:
        return {i["id"] for i in (self.run("ready", "--type", "task", "--label", LABEL_STORY) or [])}

    def show(self, issue_id: str) -> dict | None:
        data = self.run("show", issue_id)
        if isinstance(data, list):
            return data[0] if data else None
        return data

    # --- mutations ---
    def create(self, title: str, **kw: str) -> str | None:
        args = ["create", title]
        for k, v in kw.items():
            if v is None or v == "":
                continue
            args += [f"--{k.replace('_', '-')}", v]
        data = self.run(*args, mutating=True)
        if data is None:
            return None
        return data["id"] if isinstance(data, dict) else data[0]["id"]

    def update(self, issue_id: str, **kw: str | bool) -> None:
        """`True` is a bare flag (`claim=True` → `--claim`); a string, even "", is the flag's value."""
        args = ["update", issue_id]
        for k, v in kw.items():
            args.append(f"--{k.replace('_', '-')}")
            if v is not True:
                args.append(v)
        self.run(*args, mutating=True)

    def close(self, issue_id: str, reason: str, actor: str | None = None) -> None:
        self.run("close", issue_id, "--reason", reason, mutating=True, actor=actor)

    def reopen(self, issue_id: str, reason: str) -> None:
        self.run("reopen", issue_id, "--reason", reason, mutating=True)

    def dep_add(self, dependent: str, blocker: str) -> None:
        self.run("dep", "add", dependent, blocker, json_out=False, mutating=True)


def _q(s: str) -> str:
    return s if re.fullmatch(r"[\w./:=,+-]+", s) else json.dumps(s)


# ----------------------------------------------------------------------------
# epics.md parsing
# ----------------------------------------------------------------------------
@dataclass
class Story:
    epic: int
    num: str
    title: str
    body: list[str] = field(default_factory=list)
    depends: list[str] = field(default_factory=list)  # "1.3" style refs
    epic_depends: list[int] = field(default_factory=list)  # `Depends on: Epic K` written under the story

    @property
    def key(self) -> str:
        return f"{self.epic}-{self.num}-{_slug(self.title)}"

    @property
    def ref(self) -> str:
        return f"{self.epic}.{self.num}"

    def description(self) -> str:
        """The 'As a / I want / So that' block (everything before Acceptance Criteria)."""
        out = []
        for line in self.body:
            if ACCEPTANCE_RE.match(line):
                break
            if DEPENDS_RE.match(line):
                continue
            out.append(line)
        return "\n".join(out).strip()

    def acceptance(self) -> str:
        out, on = [], False
        for line in self.body:
            if ACCEPTANCE_RE.match(line):
                on = True
                continue
            if on:
                out.append(line)
        return "\n".join(out).strip()


@dataclass
class Epic:
    num: int
    title: str
    goal: list[str] = field(default_factory=list)
    depends: list[int] = field(default_factory=list)
    stories: list[Story] = field(default_factory=list)

    @property
    def key(self) -> str:
        return f"epic-{self.num}"


def _extend_unique(dst: list, items: list) -> None:
    dst.extend(x for x in dict.fromkeys(items) if x not in dst)


def parse_epics(path: Path) -> list[Epic]:
    epics: dict[int, Epic] = {}
    cur_epic: Epic | None = None
    cur_story: Story | None = None
    in_fence = False
    in_list = False  # "## Epic List" summary section — headings there are duplicates
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.rstrip()
        if FENCE_RE.match(line):
            in_fence = not in_fence
        if in_fence:
            if cur_story is not None:
                cur_story.body.append(line)
            continue
        if re.match(r"^##\s+Epic List\s*$", line, re.IGNORECASE):
            in_list = True
            continue
        em = EPIC_RE.match(line)
        if em and line.startswith("#"):
            n, title = int(em.group(1)), em.group(2).strip()
            # "## Epic List" holds "### Epic N:" summaries; the body uses "## Epic N:".
            # Summaries may carry a `Depends on:` line, so track the epic, but never its prose.
            if in_list and line.startswith("###"):
                cur_epic = epics.setdefault(n, Epic(n, title))
                cur_story = None
                continue
            in_list = False
            cur_epic = epics.setdefault(n, Epic(n, title))
            cur_epic.title = title
            cur_story = None
            continue
        sm = STORY_RE.match(line)
        if sm and line.startswith("#") and cur_epic is not None and not in_list:
            cur_story = Story(int(sm.group(1)), sm.group(2), sm.group(3).strip())
            cur_epic.stories.append(cur_story)
            continue
        if line.startswith("## ") and cur_epic is not None and not in_list:
            # A non-epic H2 after the epics (e.g. "## Summary") ends story capture.
            cur_story = None
            continue
        dm = DEPENDS_RE.match(line)
        if dm:
            refs = dm.group(1)
            epic_refs = [int(x) for x in EPIC_REF_RE.findall(refs)]
            if cur_story is not None:
                _extend_unique(cur_story.depends, [f"{a}.{b}" for a, b in STORY_REF_RE.findall(refs)])
                _extend_unique(cur_story.epic_depends, epic_refs)
            elif cur_epic is not None:
                _extend_unique(cur_epic.depends, epic_refs)
        if cur_story is not None:
            cur_story.body.append(line)
        elif cur_epic is not None and line.strip() and not in_list and not dm:
            cur_epic.goal.append(line)
    return [epics[k] for k in sorted(epics)]


# ----------------------------------------------------------------------------
# sprint-status.yaml — minimal, comment-preserving line editor
# ----------------------------------------------------------------------------
class SprintStatus:
    """Only touches `development_status:` entries and top-level scalars we own.
    Everything else (comments, action_items, ordering) is preserved verbatim."""

    KV_RE = re.compile(r"^(\s{2,})([\w-]+)\s*:\s*([\w-]+)\s*(#.*)?$")

    def __init__(self, path: Path):
        self.path = path
        self.lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
        self.changed = False

    def exists(self) -> bool:
        return bool(self.lines)

    def entries(self) -> dict[str, str]:
        out, on = {}, False
        for line in self.lines:
            if re.match(r"^development_status\s*:", line):
                on = True
                continue
            if on and line and not line.startswith(" ") and not line.startswith("#"):
                on = False
            if on:
                m = self.KV_RE.match(line)
                if m:
                    out[m.group(2)] = m.group(3)
        return out

    def set(self, key: str, value: str) -> bool:
        on = False
        for i, line in enumerate(self.lines):
            if re.match(r"^development_status\s*:", line):
                on = True
                continue
            if on and line and not line.startswith(" ") and not line.startswith("#"):
                on = False
            if on:
                m = self.KV_RE.match(line)
                if m and m.group(2) == key:
                    if m.group(3) == value:
                        return False
                    tail = f"  {m.group(4)}" if m.group(4) else ""
                    self.lines[i] = f"{m.group(1)}{key}: {value}{tail}"
                    self.changed = True
                    return True
        return False

    def set_top(self, key: str, value: str) -> None:
        for i, line in enumerate(self.lines):
            if re.match(rf"^{re.escape(key)}\s*:", line):
                new = f"{key}: {value}"
                if self.lines[i] != new:
                    self.lines[i] = new
                    self.changed = True
                return
        # insert after `generated:` if present, else at top
        idx = next((i + 1 for i, l in enumerate(self.lines) if l.startswith("generated:")), 0)
        self.lines.insert(idx, f"{key}: {value}")
        self.changed = True

    def save(self, dry_run: bool) -> None:
        if not self.changed:
            return
        self.set_top("last_updated", datetime.now().strftime("%m-%d-%Y %H:%M"))
        if dry_run:
            print(f"  [dry-run] would write {self.path}")
            return
        tmp = self.path.with_suffix(".yaml.tmp")
        tmp.write_text("\n".join(self.lines) + "\n", encoding="utf-8")
        tmp.replace(self.path)


# ----------------------------------------------------------------------------
# beads index
# ----------------------------------------------------------------------------
@dataclass
class Index:
    stories: dict[str, dict]  # bmad_story_key -> issue
    epics: dict[str, dict]  # epic-N -> issue
    gates: dict[str, dict]  # epic-N -> "Epic N complete" milestone task
    statuses: dict[str, str]  # every bead id -> status (for blocker display)


def list_status(bd: BD, status: str) -> list[dict]:
    """`bd list --status <status>`, tolerating exactly one failure: `review` on a clone where the
    custom status is not configured yet (doctor reports that). Anything else — a locked Dolt
    database, say — must propagate: a silently partial index makes `import` create duplicates."""
    try:
        return bd.list(status=status)
    except RuntimeError as ex:
        if status == "review" and "invalid status" in str(ex):
            return []
        raise


def load_index(bd: BD) -> Index:
    stories, epics, gates, statuses = {}, {}, {}, {}
    seen = set()
    for status in ("open", "in_progress", "blocked", "deferred", "review", "closed"):
        for issue in list_status(bd, status):
            if issue["id"] in seen:
                continue
            seen.add(issue["id"])
            statuses[issue["id"]] = issue.get("status", status)
            meta = issue.get("metadata") or {}
            if LABEL_STORY in (issue.get("labels") or []) and meta.get(META_STORY_KEY):
                stories[meta[META_STORY_KEY]] = issue
            if issue.get("issue_type") == "epic" and meta.get(META_EPIC_KEY):
                epics[meta[META_EPIC_KEY]] = issue
            if meta.get(META_GATE_KEY):
                gates[meta[META_GATE_KEY]] = issue
    return Index(stories, epics, gates, statuses)


def _dep_type(d: dict) -> str:
    # `bd show` expands deps as {id, dependency_type, status}; `bd list` gives raw {depends_on_id, type}.
    return d.get("dependency_type") or d.get("type") or "blocks"


def _dep_target(d: dict) -> str:
    return d.get("id") or d.get("depends_on_id") or ""


def open_blockers(issue: dict, statuses: dict[str, str] | None = None) -> list[str]:
    out = []
    for d in issue.get("dependencies") or []:
        if _dep_type(d) != "blocks":
            continue
        tid = _dep_target(d)
        st = d.get("status") or (statuses or {}).get(tid, "open")
        if st not in ("closed", "tombstone"):
            out.append(tid)
    return out


# ----------------------------------------------------------------------------
# commands
# ----------------------------------------------------------------------------
def cmd_import(args: argparse.Namespace) -> int:
    root = project_root()
    planning, _ = bmm_paths(root)
    epics_path = Path(args.epics) if args.epics else find_epics_file(planning)
    if not epics_path or not epics_path.exists():
        print(f"error: no epics file found under {planning} (pass --epics)", file=sys.stderr)
        return 1
    bd = BD(root, dry_run=args.dry_run, verbose=args.verbose)
    epics = parse_epics(epics_path)
    if not epics:
        print(f"error: no `## Epic N:` headings found in {epics_path}", file=sys.stderr)
        return 1
    idx = load_index(bd)
    created = updated = deps = 0
    story_ids: dict[str, str] = {s.key: i["id"] for s, i in ((s, idx.stories[s.key]) for e in epics for s in e.stories if s.key in idx.stories)}
    epic_ids: dict[int, str] = {int(k.split("-")[1]): v["id"] for k, v in idx.epics.items()}

    print(f"Importing {epics_path.relative_to(root)} → beads ({sum(len(e.stories) for e in epics)} stories in {len(epics)} epics)")
    for e in epics:
        title = f"Epic {e.num}: {e.title}"
        existing = idx.epics.get(e.key)
        if existing:
            if existing["title"] != title:
                bd.update(existing["id"], title=title)
                updated += 1
            eid = existing["id"]
        else:
            eid = bd.create(
                title,
                type="epic",
                priority=str(args.priority),
                description="\n".join(e.goal).strip(),
                labels=f"{LABEL_EPIC},{e.key}",
                metadata=json.dumps({META_EPIC_KEY: e.key, "bmad_epic": e.num, "source": str(epics_path.relative_to(root))}),
            ) or f"<epic-{e.num}>"
            created += 1
            print(f"  + {eid}  {title}")
        epic_ids[e.num] = eid

        # A story added to a finished epic (e.g. by correct-course): the epic has open work again,
        # so its bead and its "Epic N complete" milestone reopen and dependent epics block again.
        new = [s for s in e.stories if s.key not in idx.stories]
        finished = [i for i in (existing, idx.gates.get(e.key)) if i and i.get("status") == "closed"]
        if new and finished:
            for i in finished:
                bd.reopen(i["id"], f"new story {new[0].ref} added to Epic {e.num}")
                i["status"] = "open"
            print(f"  ! Epic {e.num} reopened — new story {new[0].ref}; epics that depend on it are blocked again")

        for s in e.stories:
            stitle = f"Story {s.ref}: {s.title}"
            existing = idx.stories.get(s.key)
            if existing:
                sid = existing["id"]
                if existing["title"] != stitle:
                    bd.update(sid, title=stitle)
                    updated += 1
            else:
                sid = bd.create(
                    stitle,
                    type="task",
                    priority=str(args.priority),
                    parent=eid,
                    labels=f"{LABEL_STORY},{e.key}",
                    description=s.description(),
                    acceptance=s.acceptance(),
                    metadata=json.dumps({META_STORY_KEY: s.key, "bmad_epic": e.num, "bmad_story": s.num, "bmad_ref": s.ref}),
                ) or f"<{s.key}>"
                created += 1
                print(f"  + {sid}  {stitle}  [{s.key}]")
            story_ids[s.key] = sid

    # Dependencies: explicit `Depends on:` lines, optional sequential fallback.
    by_ref = {s.ref: s for e in epics for s in e.stories}
    wanted: list[tuple[str, str, str]] = []  # (dependent_id, blocker_id, why)
    gated: set[int] = set()

    def _gate_for(en: int, unknown: str) -> str | None:
        # beads rule: tasks can only block tasks. So a dependency on an epic goes through a
        # milestone task "Epic N complete" (blocked by every story of N); `sync` closes it.
        prior = next((x for x in epics if x.num == en), None)
        if prior is None or en not in epic_ids:
            print(f"  ! {unknown} — skipped")
            return None
        gate_id = _ensure_gate(bd, idx, prior, epic_ids[en], args.priority)
        if en not in gated:
            gated.add(en)
            for s in prior.stories:
                wanted.append((gate_id, story_ids[s.key], f"Epic {en} gate waits on {s.ref}"))
        return gate_id

    for e in epics:
        prev: Story | None = None
        for s in e.stories:
            for ref in s.depends:
                if ref in by_ref:
                    wanted.append((story_ids[s.key], story_ids[by_ref[ref].key], f"{s.ref} depends on {ref}"))
                else:
                    print(f"  ! {s.ref} depends on unknown story {ref} — skipped")
            if args.deps == "sequential" and prev is not None and not s.depends and not s.epic_depends:
                wanted.append((story_ids[s.key], story_ids[prev.key], f"{s.ref} follows {prev.ref} (sequential)"))
            prev = s
            for en in s.epic_depends:
                gate_id = _gate_for(en, f"{s.ref} depends on unknown Epic {en}")
                if gate_id:
                    wanted.append((story_ids[s.key], gate_id, f"{s.ref} depends on Epic {en}"))
        for en in e.depends:
            gate_id = _gate_for(en, f"Epic {e.num} depends on unknown Epic {en}")
            if gate_id:
                for s in e.stories:
                    wanted.append((story_ids[s.key], gate_id, f"Epic {e.num} depends on Epic {en}"))
    # existing deps (avoid duplicate adds)
    have: set[tuple[str, str]] = set()
    for issue in [*idx.stories.values(), *idx.gates.values()]:
        for d in issue.get("dependencies") or []:
            if _dep_type(d) == "blocks":
                have.add((issue["id"], _dep_target(d)))
    for dep, blocker, why in wanted:
        if (dep, blocker) in have or dep == blocker:
            continue
        have.add((dep, blocker))
        try:
            bd.dep_add(dep, blocker)
            deps += 1
            print(f"  ⇢ {dep} blocked by {blocker}  ({why})")
        except BDSchemaGate:
            raise  # every later bd call would refuse too
        except RuntimeError as ex:
            print(f"  ! {why}: {ex}")
    print(f"done: {created} created, {updated} retitled, {deps} dependencies added" + ("  (dry run)" if args.dry_run else ""))
    return 0


def _ensure_gate(bd: BD, idx: Index, epic: Epic, epic_id: str, priority: int) -> str:
    g = idx.gates.get(epic.key)
    if g:
        return g["id"]
    gid = bd.create(
        f"Epic {epic.num} complete",
        type="task",
        priority=str(priority),
        parent=epic_id,
        labels=f"epic-gate,{epic.key}",
        description=f"Milestone: closes automatically (bmad_beads sync) when every story of Epic {epic.num} is closed. Other epics depend on this.",
        metadata=json.dumps({META_GATE_KEY: epic.key, "bmad_epic": epic.num}),
    ) or f"<gate-{epic.key}>"
    idx.gates[epic.key] = {"id": gid, "dependencies": []}
    print(f"  + {gid}  Epic {epic.num} complete  [milestone]")
    return gid


def beads_to_bmad(bstat: str, yaml_status: str, is_ready: bool) -> str | None:
    """The beads→BMAD story-status decision. Pure, so it is unit-testable.

    Monotonic within the BMAD vocabulary, with two sanctioned exceptions:
    ready-for-dev → backlog when a new blocker appears, and — handled in the
    BMAD→beads pass, honoured here by *not* re-promoting — review → in-progress
    when code-review sends a story back. `review` is therefore never written
    over `in-progress` from the beads side. Unknown statuses pass through.
    """
    y_rank = BMAD_RANK.get(yaml_status)
    if y_rank is None:
        return None  # e.g. bmad-loop's awaiting-operator — pass through
    if bstat == "closed" and y_rank < BMAD_RANK["done"]:
        return "done"
    if bstat == "in_progress" and y_rank < BMAD_RANK["in-progress"]:
        return "in-progress"
    if bstat == "review" and y_rank < BMAD_RANK["in-progress"]:
        return "review"
    if bstat == "open":
        if is_ready and yaml_status == "backlog":
            return "ready-for-dev"
        if not is_ready and yaml_status == "ready-for-dev":
            return "backlog"
    return None


def cmd_sync(args: argparse.Namespace) -> int:
    root = project_root()
    _, impl = bmm_paths(root)
    status_path = Path(args.status_file) if args.status_file else impl / "sprint-status.yaml"
    bd = BD(root, dry_run=args.dry_run, verbose=args.verbose)
    ss = SprintStatus(status_path)
    if not ss.exists():
        print(f"no sprint-status.yaml at {status_path} — run /bmad-sprint-planning first; nothing to sync.")
        return 0
    idx = load_index(bd)
    entries = ss.entries()
    changes: list[str] = []

    # ---- BMAD → beads first, so milestone/epic closure and readiness see the latest state ----
    for key, yaml_status in entries.items():
        issue = idx.stories.get(key)
        if issue is None or key.startswith("epic-"):
            continue
        target = BMAD_TO_BD.get(yaml_status)
        bstat = issue.get("status", "open")
        if bstat in BD_HELD and target != "closed":
            continue
        if target and BD_RANK.get(bstat, 0) < BD_RANK[target]:
            if target == "closed":
                # bd ≥ 1.3 refuses to close a bead assigned to someone else. BMAD's `done` is
                # authoritative (code-review wrote it, often not as the builder), so close it as
                # its holder rather than with --force, which would also push past open gates.
                bd.close(issue["id"], f"BMAD sprint-status: {key} done", actor=issue.get("assignee") or None)
            else:
                bd.update(issue["id"], status=target)
            changes.append(f"{key}: beads {bstat} → {target}")
            issue["status"] = target
            idx.statuses[issue["id"]] = target
        elif yaml_status == "in-progress" and bstat == "review":
            # The one sanctioned backward move: code-review requested changes and
            # sent the story back to in-progress. BMAD owns the story lifecycle,
            # so this is authoritative — the bead follows (the claim is kept).
            bd.update(issue["id"], status="in_progress")
            changes.append(f"{key}: beads review → in_progress (code-review sent it back)")
            issue["status"] = "in_progress"
            idx.statuses[issue["id"]] = "in_progress"

    # Epic milestones + epic beads: close when every child story is closed (BMAD keeps its own epic-N row).
    for ekey, eissue in idx.epics.items():
        enum = (eissue.get("metadata") or {}).get("bmad_epic")
        kids = [s for s in idx.stories.values() if (s.get("metadata") or {}).get("bmad_epic") == enum]
        if not kids or not all(k.get("status") == "closed" for k in kids):
            continue
        gate = idx.gates.get(ekey)
        if gate and gate.get("status") != "closed":
            bd.close(gate["id"], "all stories of the epic closed")
            changes.append(f"{ekey}: milestone closed (all stories done)")
        if eissue.get("status") != "closed":
            bd.close(eissue["id"], "all stories closed")
            changes.append(f"{ekey}: beads epic closed (all stories done)")

    ready = bd.ready_ids()

    for key, yaml_status in entries.items():
        if key.startswith("epic-"):
            continue  # epic + retrospective rows are BMAD's
        issue = idx.stories.get(key)
        if issue is None:
            continue  # story not imported (or removed) — leave BMAD alone; doctor reports it
        bid, bstat = issue["id"], issue.get("status", "open")

        # ---- beads → BMAD ----
        target2 = beads_to_bmad(bstat, yaml_status, bid in ready)
        if target2 == "backlog":
            blockers = open_blockers(issue, idx.statuses)
            ss.set(key, "backlog") and changes.append(f"{key}: yaml ready-for-dev → backlog (blocked by {', '.join(blockers) or 'deps'})")
        elif target2:
            reason = {"done": "closed in beads", "in-progress": "claimed in beads",
                      "review": "beads", "ready-for-dev": "bd ready"}[target2]
            ss.set(key, target2) and changes.append(f"{key}: yaml {yaml_status} → {target2} ({reason})")

    # Epic rows: derived from story rows using BMAD's own rules (build lifts backlog→in-progress;
    # STATUS DEFINITIONS: done = all stories completed). Retrospective rows are never touched.
    entries = ss.entries()
    for ekey in [k for k in entries if re.fullmatch(r"epic-\d+", k)]:
        rows = [v for k, v in entries.items() if k.startswith(ekey[len("epic-"):] + "-") and re.match(r"^\d+-\d+", k)]
        if not rows:
            continue
        if all(v == "done" for v in rows) and entries[ekey] != "done":
            ss.set(ekey, "done") and changes.append(f"{ekey}: yaml → done (all stories done)")
        elif entries[ekey] == "done" and any(v in BMAD_RANK and v != "done" for v in rows):
            ss.set(ekey, "in-progress") and changes.append(f"{ekey}: yaml done → in-progress (a story was added)")
        elif entries[ekey] == "backlog" and any(BMAD_RANK.get(v, 0) >= BMAD_RANK["in-progress"] for v in rows):
            ss.set(ekey, "in-progress") and changes.append(f"{ekey}: yaml backlog → in-progress (first story started)")

    ss.set_top("tracking_system", "beads")
    ss.save(args.dry_run)
    if changes:
        print("\n".join(f"  • {c}" for c in changes))
    print(f"sync complete: {len(changes)} change(s)" + ("  (dry run)" if args.dry_run else ""))
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    root = project_root()
    _, impl = bmm_paths(root)
    bd = BD(root)
    idx = load_index(bd)
    ready = bd.ready_ids()
    ss = SprintStatus(Path(args.status_file) if args.status_file else impl / "sprint-status.yaml")
    entries = ss.entries() if ss.exists() else {}
    rows = []
    keys = sorted(set(entries) | set(idx.stories), key=_key_sort)
    for k in keys:
        if k.startswith("epic-"):
            continue
        issue = idx.stories.get(k)
        rows.append((
            k,
            issue["id"] if issue else "—",
            entries.get(k, "—"),
            issue.get("status", "—") if issue else "—",
            ("READY" if issue and issue["id"] in ready else ("blocked:" + ",".join(open_blockers(issue, idx.statuses)) if issue and issue.get("status") == "open" else "")),
            (issue.get("assignee") or "") if issue else "",
        ))
    if args.json:
        print(json.dumps([dict(zip(("story_key", "bead", "yaml", "beads", "ready", "assignee"), r)) for r in rows], indent=2))
        return 0
    w = [max(len(str(r[i])) for r in rows + [("story_key", "bead", "yaml", "beads", "ready", "assignee")]) for i in range(6)]
    hdr = ("story_key", "bead", "yaml", "beads", "ready", "assignee")
    print("  ".join(h.ljust(w[i]) for i, h in enumerate(hdr)))
    for r in rows:
        print("  ".join(str(c).ljust(w[i]) for i, c in enumerate(r)))
    return 0


def _key_sort(k: str):
    m = re.match(r"^(\d+)-(\d+)([a-z]?)", k)
    return (int(m.group(1)), int(m.group(2)), m.group(3)) if m else (10**6, 0, k)


def cmd_claim(args: argparse.Namespace) -> int:
    """The one hard guard in the bridge. `/bmad-build` calls this on activation; a non-zero exit
    is the signal to stop. Neither BMAD (no readiness check in build step-01) nor beads (a
    blocked bead can still be claimed) enforces readiness on their own, so that check lives here.
    Ownership does not: `bd update --claim` is atomic and refuses a bead someone else holds, so
    bd decides who wins, under the same actor as every other call in this run."""
    root = project_root()
    bd = BD(root, verbose=args.verbose, actor=args.actor)
    idx = load_index(bd)
    key = args.story_key.strip()
    issue = idx.stories.get(key)
    if issue is None:
        # accept a bead id too
        issue = next((i for i in idx.stories.values() if i["id"] == key), None)
    if issue is None:
        print(f"claim: no bead for story '{key}' — run `bmad_beads.py import` first (or the key is misspelled)", file=sys.stderr)
        return 1
    bid, st, who = issue["id"], issue.get("status", "open"), issue.get("assignee") or ""
    me = args.actor or os.environ.get("BEADS_ACTOR") or _git_user(root) or os.environ.get("USER", "")
    if st == "closed":
        print(f"claim: {bid} ({key}) is already closed — nothing to build", file=sys.stderr)
        return 1
    if st == "review":
        print(f"claim: {bid} ({key}) is in review — run /bmad-code-review, not /bmad-build", file=sys.stderr)
        return 1
    if st in BD_HELD:
        print(f"claim: {bid} ({key}) is marked {st} — `bd show {bid}` for the reason", file=sys.stderr)
        return 1
    if st == "in_progress" and not who:
        # Promoted by sync from yaml `in-progress` without a claim. bd will not --claim an
        # in_progress bead, so take it with a conditional assign: exactly one agent wins.
        try:
            bd.update(bid, assignee=me, if_assignee="")
        except BDError as ex:
            if ex.returncode != BD_GUARD_MISMATCH:
                raise
            print(f"claim: {bid} ({key}) was claimed by someone else just now — pick another story (bd ready)", file=sys.stderr)
            return 1
        print(f"claim: {bid} ({key}) claimed (it was in progress with no assignee)")
        return 0
    forced = False
    if st != "in_progress":
        ready = bd.ready_ids()
        if bid not in ready and not args.force:
            blockers = open_blockers(issue, idx.statuses)
            names = ", ".join(f"{b} ({_title_of(bd, b)})" for b in blockers) or "unknown — see `bd dep tree`"
            print(f"claim: {bid} ({key}) is NOT ready — blocked by {names}", file=sys.stderr)
            print(f"        finish the blockers first, or `bmad_beads.py claim {key} --force` to override on purpose", file=sys.stderr)
            return 1
        forced = bid not in ready
    try:
        bd.update(bid, claim=True)  # idempotent for the current holder
    except BDSchemaGate:
        raise  # not a claim conflict: "pick another story" would be the wrong advice
    except BDError as ex:
        print(f"claim: {bid} ({key}) not claimed — {str(ex).splitlines()[0]}", file=sys.stderr)
        print("        pick another story (bd ready) or ask the holder to release it", file=sys.stderr)
        return 1
    if st == "in_progress":
        print(f"claim: {bid} ({key}) already in progress by you — resuming")
    else:
        print(f"claim: {bid} ({key}) claimed" + (" (forced past open blockers)" if forced else ""))
    return 0


def _git_user(root: Path) -> str:
    r = subprocess.run(["git", "config", "user.name"], cwd=root, capture_output=True, text=True)
    return r.stdout.strip()


def _title_of(bd: BD, bid: str) -> str:
    try:
        i = bd.show(bid)
        return (i or {}).get("title", "")[:50]
    except RuntimeError:
        return ""


def bmad_version(root: Path) -> str | None:
    """`installation: version:` from BMAD's _bmad/_config/manifest.yaml."""
    manifest = root / "_bmad" / "_config" / "manifest.yaml"
    if not manifest.exists():
        return None
    m = re.search(r"^installation:\s*\n(?:[ \t]+.*\n)*?[ \t]+version:\s*[\"']?([\w.+-]+)", manifest.read_text(encoding="utf-8"), re.M)
    return m.group(1) if m else None


def sync_remote_finding(remotes: list[dict], local_only: bool = False) -> tuple[str, str]:
    """doctor's verdict on where `bd dolt push` sends this project's beads. Push reads the Dolt
    remotes (`bd dolt remote list`), not `sync.remote`, and skips them all under
    `dolt.local-only` (set by `bootstrap.sh --local-only`)."""
    if local_only:
        return "ok", "beads is local only (dolt.local-only): `bd dolt push` skips even with a remote"
    for r in remotes:
        if TEMPLATE_REPO.search(r.get("url") or ""):
            return "fail", (f"beads syncs to the template repo ({r['url']}): `bd dolt push` would publish this "
                            f"project's beads there. Run `bd dolt remote remove {r['name']}` and "
                            "`bd config unset sync.remote`, then add your own remote or stay local")
    if remotes:
        return "ok", "beads syncs to " + ", ".join(f"{r['name']} ({r['url']})" for r in remotes)
    return "ok", "beads is local only: no Dolt remote, so `bd dolt push` skips"


def hooks_finding(hooks_path: str, root: Path) -> tuple[str, str] | None:
    """doctor's verdict on git hooks. bd's hooks, and any hook the repo had before that bd copied
    in, live in the committed .beads/hooks and run only while core.hooksPath points there: a clone
    that skipped bootstrap lacks it, and husky resets it on `npm install` (#60)."""
    hooks = root / ".beads" / "hooks"
    if not hooks.is_dir():
        return None
    fix = "`bd hooks install --beads` (or re-run scripts/bootstrap.sh)"
    if not hooks_path:
        return "warn", f"git hooks off: core.hooksPath isn't set, so nothing in .beads/hooks runs — {fix}"
    if (root / hooks_path).resolve() != hooks.resolve():
        return "warn", f"git hooks: core.hooksPath is {hooks_path}, so nothing in .beads/hooks runs — {fix}"
    return "ok", "git hooks run from .beads/hooks"


def metrics_finding(status: str) -> tuple[str, str]:
    """doctor's report on bd's anonymous usage metrics, from the first line of `bd metrics` (it
    ignores --json). Whether they are on is each user's own choice, so never a failure (#63)."""
    first = (status or "").strip().split("\n", 1)[0]
    if first.endswith(": OFF"):
        return "ok", "bd usage metrics off"
    if first.endswith(": ON"):
        return "warn", ("bd sends anonymous usage metrics (command names) from this machine: see SECURITY.md. "
                        "Off: `bd metrics off`, or BD_DISABLE_METRICS=1")
    return "warn", f"could not tell whether bd usage metrics are on: {first or 'no output'}"


def database_finding(where: object, error: Exception) -> tuple[str, str]:
    """doctor's verdict when bd could not read the project's config. A fresh clone has the
    committed .beads/config.yaml but not the database, which is gitignored (#61); `bd where`
    then reports no `database_path`. bd ≥ 1.4 refusing an older schema fails too, since every
    bridge command would (#82). Any other failure stays a warning."""
    if isinstance(error, BDSchemaGate):
        return "fail", error.message
    if isinstance(where, dict) and not where.get("database_path"):
        return "fail", "no beads database here (a fresh clone?) — run scripts/bootstrap.sh, which fetches it with `bd bootstrap`"
    return "warn", f"could not read beads config: {error}"


def cmd_doctor(args: argparse.Namespace) -> int:
    root = project_root()
    planning, impl = bmm_paths(root)
    hard = 0

    def ok(msg):
        print(f"  ✓ {msg}")

    def warn(msg):
        print(f"  ! {msg}")

    def fail(msg):
        nonlocal hard
        hard += 1
        print(f"  ✗ {msg}")

    def check(cond, good, bad, on_bad):
        ok(good) if cond else on_bad(bad)

    print(f"project: {root}")
    if shutil.which("bd"):
        bd_version = subprocess.run(["bd", "version"], capture_output=True, text=True).stdout.strip()
        ok(f"bd on PATH ({bd_version})")
        m = re.search(r"(\d+)\.(\d+)\.(\d+)", bd_version)
        installed_bd = ".".join(m.groups()) if m else "?"
        if m and tuple(map(int, m.groups())) < (1, 3, 0):
            warn("bd < 1.3 — `claim` needs `bd update --if-assignee` (1.3+) for a story in progress with no assignee")
    else:
        fail("bd not on PATH — brew install beads | npm i -g @beads/bd")
        return 1
    check((root / ".beads" / "config.yaml").exists(), ".beads/ initialised", ".beads/ missing — run scripts/bootstrap.sh or `bd init`", fail)
    check((root / "_bmad" / "bmm" / "config.yaml").exists(), "_bmad/ installed", "_bmad/ missing — bash scripts/bootstrap.sh (or npx bmad-method@6 install)", fail)
    installed = {"BMAD": bmad_version(root) or "?", "bd": installed_bd}
    pair = " / ".join(f"{k} {v}" for k, v in installed.items())
    want = " / ".join(f"{k} {v}" for k, v in VALIDATED.items())
    check(installed == VALIDATED, f"{pair} — the validated pair", f"{pair} installed; the bridge was last validated on {want} — run `task test` and watch the first sync (see docs/BLUEPRINT.md §6)", warn)
    bd = BD(root)
    has_db = True
    try:
        custom = bd.run("config", "get", "status.custom", json_out=False)
        check("review" in (custom or ""), "beads custom status `review` configured", "beads lacks custom status `review` — bd config set status.custom review:wip", fail)
    except RuntimeError as ex:
        try:
            where = bd.run("where")
        except RuntimeError:
            where = None
        level, msg = database_finding(where, ex)
        has_db = level != "fail"
        (fail if level == "fail" else warn)(msg)
    if has_db:
        try:
            flag = bd.run("config", "get", "dolt.local-only")
            local_only = isinstance(flag, dict) and str(flag.get("value", "")).lower() == "true"
            level, msg = sync_remote_finding(bd.run("dolt", "remote", "list") or [], local_only)
            (fail if level == "fail" else ok)(msg)
        except RuntimeError as ex:
            warn(f"could not list beads remotes: {ex}")
    try:
        level, msg = metrics_finding(str(bd.run("metrics", json_out=False) or ""))
    except RuntimeError as ex:
        level, msg = "warn", f"could not read bd metrics status: {ex}"
    (ok if level == "ok" else warn)(msg)
    hooks_path = subprocess.run(["git", "config", "core.hooksPath"], cwd=root, capture_output=True, text=True).stdout.strip()
    finding = hooks_finding(hooks_path, root)
    if finding:
        (ok if finding[0] == "ok" else warn)(finding[1])
    settings = root / ".claude" / "settings.json"
    if settings.exists() and "bd prime" in settings.read_text(encoding="utf-8"):
        ok("Claude Code SessionStart hook → bd prime")
    else:
        warn("no `bd prime` SessionStart hook in .claude/settings.json — bd setup claude")
    for name in ("bmad-create-epics-and-stories", "bmad-sprint-planning", "bmad-build", "bmad-code-review"):
        p = root / "_bmad" / "custom" / f"{name}.toml"
        check(p.exists(), f"_bmad/custom/{name}.toml present", f"_bmad/custom/{name}.toml missing — BMAD will not call the bridge on completion", warn)
    # An override whose filename matches no installed skill is silently never applied.
    skills_dir = root / ".claude" / "skills"
    if skills_dir.is_dir():
        installed = {d.name for d in skills_dir.iterdir() if d.is_dir()}
        for p in sorted((root / "_bmad" / "custom").glob("*.toml")):
            if p.name.startswith("config") or p.name.endswith(".user.toml"):
                continue
            check(p.stem in installed, f"override {p.name} matches installed skill", f"override {p.name} matches NO installed skill — it will never be applied (typo?)", warn)
    # Taskfile: an unquoted {{.CLI_ARGS}} inside a flow sequence is invalid YAML and breaks every `task` command.
    tf = root / "Taskfile.yml"
    if tf.exists():
        bad_lines = [n for n, line in enumerate(tf.read_text(encoding="utf-8").splitlines(), 1)
                     if "cmds: [" in line and "{{" in line and "['" not in line and '["' not in line]
        check(not bad_lines, "Taskfile.yml quoting OK", f"Taskfile.yml lines {bad_lines}: unquoted {{{{...}}}} in a flow sequence is invalid YAML — quote the command", warn)
    ep = find_epics_file(planning)
    check(bool(ep), f"epics file: {ep.relative_to(root) if ep else ''}", "no epics file yet (run /bmad-create-epics-and-stories)", warn)
    dw = impl / "deferred-work.md"
    if dw.exists():
        # Convention (#10): beads own deferred work; each markdown entry is a
        # pointer whose first field is `bead: <id>`. Entries without one are a
        # second register waiting to drift.
        unlinked = sum(1 for line in dw.read_text(encoding="utf-8").splitlines()
                       if line.startswith("- ") and not line.startswith("- bead:"))
        if unlinked:
            warn(f"deferred-work.md: {unlinked} entr{'y' if unlinked == 1 else 'ies'} without a leading `bead: <id>` — file the bead first, then point at it")
    ss = SprintStatus(impl / "sprint-status.yaml")
    if ss.exists() and has_db:
        idx = load_index(bd)
        # A bead carrying the `story` label but no bmad_story_key is usually a child
        # bead created under a story (children inherit the parent's labels) — it
        # pollutes `bd ready --label story` views. Discovered work belongs in
        # top-level beads linked with --deps discovered-from:<story>.
        mislabelled = []
        for status in ("open", "in_progress", "blocked", "review"):
            for i in list_status(bd, status):
                if LABEL_STORY in (i.get("labels") or []) and not (i.get("metadata") or {}).get(META_STORY_KEY):
                    mislabelled.append(i["id"])
        if mislabelled:
            warn(f"beads carry the `story` label but no bmad_story_key (child beads inherit labels; recreate as top-level with --deps discovered-from): {', '.join(sorted(set(mislabelled))[:5])}")
        entries = {k: v for k, v in ss.entries().items() if not k.startswith("epic-")}
        missing = [k for k in entries if k not in idx.stories]
        orphans = [k for k in idx.stories if k not in entries]
        check(not missing, "every sprint-status story has a bead", f"{len(missing)} sprint-status stories have no bead (run import): {', '.join(missing[:5])}{'…' if len(missing)>5 else ''}", warn)
        if orphans:
            warn(f"{len(orphans)} beads not in sprint-status (renamed/removed stories?): {', '.join(orphans[:5])}")
        if ep:
            keys = {s.key for e in parse_epics(ep) for s in e.stories}
            drift = [k for k in entries if k not in keys]
            check(not drift, "sprint-status keys match epics.md", f"{len(drift)} sprint-status keys not in epics.md (retitled story? re-run sprint-planning then import): {', '.join(drift[:5])}", warn)
    elif not ss.exists():
        warn("no sprint-status.yaml yet (run /bmad-sprint-planning)")
    print("doctor: " + ("OK" if not hard else f"{hard} hard failure(s)"))
    return 1 if hard else 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="bmad_beads", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("import", help="epics.md → beads (idempotent)")
    a.add_argument("--epics", help="path to epics.md (default: BMAD planning_artifacts)")
    a.add_argument("--deps", choices=["explicit", "sequential"], default="explicit", help="explicit: only `Depends on:` lines; sequential: also chain stories within an epic when no line is given")
    a.add_argument("--priority", type=int, default=2)
    a.add_argument("--dry-run", action="store_true")
    a.add_argument("-v", "--verbose", action="store_true")
    a.set_defaults(fn=cmd_import)
    s = sub.add_parser("sync", help="sprint-status.yaml ↔ beads (idempotent)")
    s.add_argument("--status-file")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("-v", "--verbose", action="store_true")
    s.set_defaults(fn=cmd_sync)
    t = sub.add_parser("status", help="stories × (yaml, beads, ready)")
    t.add_argument("--status-file")
    t.add_argument("--json", action="store_true")
    t.set_defaults(fn=cmd_status)
    c = sub.add_parser("claim", help="guard + claim a story's bead before /bmad-build (exit 1 if not ready)")
    c.add_argument("story_key", help="bmad story key (e.g. 2-1-read-endpoint) or bead id")
    c.add_argument("--force", action="store_true", help="claim even though blockers are open")
    c.add_argument("--actor", help="who is claiming; passed to every bd call (default: BEADS_ACTOR, git user.name, USER)")
    c.add_argument("-v", "--verbose", action="store_true")
    c.set_defaults(fn=cmd_claim)
    d = sub.add_parser("doctor", help="preconditions + drift")
    d.set_defaults(fn=cmd_doctor)
    args = p.parse_args(argv)
    try:
        return args.fn(args)
    except RuntimeError as ex:
        print(f"error: {ex}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
