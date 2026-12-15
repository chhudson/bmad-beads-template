#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Unit tests for the bridge (no `bd` required: commands run against an in-memory FakeBD).
Run: uv run scripts/test_bmad_beads.py"""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent))
import bmad_beads as bb  # noqa: E402

# bd 1.4.0's stderr on opening a database bd 1.3.1 made, without and with --json (#82).
SCHEMA_GATE = {form: (Path(__file__).parent / "fixtures" / f"bd-1.4.0-schema-gate.{form}").read_text(encoding="utf-8")
               for form in ("txt", "json")}

EPICS = """---
stepsCompleted: [1, 2, 3, 4]
---
# demo - Epic Breakdown

## Epic List

### Epic 1: Foundations
### Epic 2: Serving
**Depends on:** Epic 1

## Epic 1: Foundations

Goal text for epic one.

### Story 1.1: Schema exists

As a dev,
I want a schema,
So that data has a home.

**Acceptance Criteria:**

**Given** nothing
**When** migrate runs
**Then** tables exist

### Story 1.2: Seed data

**Depends on:** 1.1

As a dev,
I want seeds,
So that tests have data.

**Acceptance Criteria:**

**Given** a schema
**When** seed runs
**Then** rows exist

```
### Story 9.9: not a story (fenced)
```

## Epic 2: Serving

### Story 2.1: Read endpoint (v1)

As an analyst,
I want an endpoint,
So that I can read.

**Acceptance Criteria:**

**Given** rows **When** GET **Then** 200

## Summary

Trailing prose that is not a story.
"""

SPRINT = """# comment stays
generated: 08-30-2026 00:00
last_updated: 08-30-2026 00:00
project: demo
tracking_system: file-system
story_location: "x"

development_status:
  epic-1: backlog
  1-1-schema-exists: backlog   # inline comment
  1-2-seed-data: backlog
  epic-1-retrospective: optional
  epic-2: backlog
  2-1-read-endpoint-v1: ready-for-dev
  epic-2-retrospective: optional

action_items:
  - epic: 1
    action: "keep"
    status: open
"""


class ParserTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "epics.md"
        self.path.write_text(EPICS, encoding="utf-8")
        self.epics = bb.parse_epics(self.path)

    def tearDown(self):
        self.tmp.cleanup()

    def test_epics_and_stories(self):
        self.assertEqual([e.num for e in self.epics], [1, 2])
        self.assertEqual([s.ref for s in self.epics[0].stories], ["1.1", "1.2"])
        self.assertEqual([s.ref for s in self.epics[1].stories], ["2.1"])

    def test_keys_match_bmad_slug_rule(self):
        self.assertEqual(self.epics[0].stories[0].key, "1-1-schema-exists")
        self.assertEqual(self.epics[1].stories[0].key, "2-1-read-endpoint-v1")

    def test_dependencies(self):
        self.assertEqual(self.epics[0].stories[1].depends, ["1.1"])
        self.assertEqual(self.epics[1].depends, [1])  # from the Epic List summary

    def test_epic_list_does_not_pollute(self):
        self.assertEqual(self.epics[0].title, "Foundations")
        self.assertEqual(self.epics[0].goal, ["Goal text for epic one."])

    def test_fenced_and_trailing_sections_ignored(self):
        refs = [s.ref for e in self.epics for s in e.stories]
        self.assertNotIn("9.9", refs)

    def test_description_and_acceptance_split(self):
        s = self.epics[0].stories[1]
        self.assertTrue(s.description().startswith("As a dev,"))
        self.assertNotIn("Depends on", s.description())
        self.assertIn("**Given** a schema", s.acceptance())
        self.assertNotIn("As a dev", s.acceptance())

    def test_slug_rule(self):
        self.assertEqual(bb._slug("Two identifiers for one thing can be joined, and unjoined"),
                         "two-identifiers-for-one-thing-can-be-joined-and-unjoined")
        self.assertEqual(len(bb._slug("x" * 100)), 60)


EDGE_EPICS = """## Epic List

### Epic 1: A
### Epic 2: B
**Depends on:** Epic 1

## Epic 1: A

### Story 1.1: One

As a dev.

#### Acceptance Criteria

**Given** x **Then** y

### Story 1.2: Two

Blocked by 1.1 legal review of v1.1 wording

## Epic 2: B

**Depends on:** Epic 1

### Story 2.1: Three

**Depends on**: Epic 1, 1.2, 1.2

## Epic 3: C

**Depends on:** Epic 1

### Story 3.1: Four

## Epic 4: D

### Story 4.1: Five

**Depends on:** Epic 1
"""


class ParserEdgeCaseTests(unittest.TestCase):
    """#22."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        path = Path(self.tmp.name) / "epics.md"
        path.write_text(EDGE_EPICS, encoding="utf-8")
        self.epics = {e.num: e for e in bb.parse_epics(path)}
        self.stories = {s.ref: s for e in self.epics.values() for s in e.stories}

    def test_story_level_epic_dependency_kept(self):
        self.assertEqual(self.stories["2.1"].epic_depends, [1])

    def test_colon_required(self):
        self.assertEqual(self.stories["1.2"].depends, [])
        self.assertIn("Blocked by 1.1 legal review", self.stories["1.2"].description())

    def test_colon_after_bold_accepted_and_deduplicated(self):
        self.assertEqual(self.stories["2.1"].depends, ["1.2"])

    def test_epic_dependency_deduplicated(self):
        self.assertEqual(self.epics[2].depends, [1])  # Epic List summary + epic body

    def test_acceptance_criteria_heading(self):
        s = self.stories["1.1"]
        self.assertEqual(s.acceptance(), "**Given** x **Then** y")
        self.assertEqual(s.description(), "As a dev.")


class SprintStatusTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "sprint-status.yaml"
        self.path.write_text(SPRINT, encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def test_entries(self):
        ss = bb.SprintStatus(self.path)
        e = ss.entries()
        self.assertEqual(e["1-1-schema-exists"], "backlog")
        self.assertEqual(e["2-1-read-endpoint-v1"], "ready-for-dev")
        self.assertNotIn("action", e)  # action_items block not parsed as statuses

    def test_set_preserves_everything_else(self):
        ss = bb.SprintStatus(self.path)
        self.assertTrue(ss.set("1-1-schema-exists", "in-progress"))
        self.assertFalse(ss.set("1-1-schema-exists", "in-progress"))  # idempotent
        ss.set_top("tracking_system", "beads")
        ss.save(dry_run=False)
        text = self.path.read_text(encoding="utf-8")
        self.assertIn("# comment stays", text)
        self.assertIn("  1-1-schema-exists: in-progress  # inline comment", text)
        self.assertIn("tracking_system: beads", text)
        self.assertIn('action: "keep"', text)
        self.assertNotIn("last_updated: 08-30-2026 00:00", text)  # refreshed

    def test_unknown_key_is_noop(self):
        ss = bb.SprintStatus(self.path)
        self.assertFalse(ss.set("nope", "done"))
        self.assertFalse(ss.changed)


class BeadsToBmadTests(unittest.TestCase):
    """The beads->BMAD decision (sync's pure core), incl. the review send-back."""

    def test_forward_moves(self):
        self.assertEqual(bb.beads_to_bmad("closed", "review", False), "done")
        self.assertEqual(bb.beads_to_bmad("in_progress", "ready-for-dev", False), "in-progress")
        self.assertEqual(bb.beads_to_bmad("review", "backlog", False), "review")
        self.assertEqual(bb.beads_to_bmad("review", "ready-for-dev", False), "review")

    def test_readiness_derivation(self):
        self.assertEqual(bb.beads_to_bmad("open", "backlog", True), "ready-for-dev")
        self.assertEqual(bb.beads_to_bmad("open", "ready-for-dev", False), "backlog")
        self.assertIsNone(bb.beads_to_bmad("open", "ready-for-dev", True))
        self.assertIsNone(bb.beads_to_bmad("open", "backlog", False))

    def test_review_never_overwrites_in_progress(self):
        # Code-review send-back: yaml in-progress + bead review must NOT be
        # re-promoted to review from the beads side (issue #12).
        self.assertIsNone(bb.beads_to_bmad("review", "in-progress", False))
        self.assertIsNone(bb.beads_to_bmad("review", "review", False))

    def test_never_regresses_done(self):
        self.assertIsNone(bb.beads_to_bmad("in_progress", "done", False))
        self.assertIsNone(bb.beads_to_bmad("open", "done", True))

    def test_unknown_status_passes_through(self):
        self.assertIsNone(bb.beads_to_bmad("closed", "awaiting-operator", False))


class BDWrapperTests(unittest.TestCase):
    def argv(self, **kw) -> list[str]:
        done = mock.Mock(returncode=0, stdout="", stderr="")
        with mock.patch.object(bb.subprocess, "run", return_value=done) as run:
            bb.BD(Path("."), actor=kw.pop("actor", None)).update("x-1", **kw)
        return run.call_args.args[0]

    def test_bare_flag_and_empty_value(self):
        self.assertEqual(self.argv(claim=True), ["bd", "update", "x-1", "--claim", "--json"])
        self.assertEqual(self.argv(assignee="me", if_assignee=""),
                         ["bd", "update", "x-1", "--assignee", "me", "--if-assignee", "", "--json"])

    def test_actor_on_every_call(self):
        self.assertEqual(self.argv(status="review", actor="me"),
                         ["bd", "update", "x-1", "--status", "review", "--actor", "me", "--json"])

    def test_non_json_output_is_a_clean_error(self):
        # #30: a stray warning on stdout used to escape main() as a JSONDecodeError traceback.
        noisy = mock.Mock(returncode=0, stdout="warning: schema skew\n[]", stderr="")
        with mock.patch.object(bb.subprocess, "run", return_value=noisy):
            with self.assertRaisesRegex(bb.BDError, "non-JSON output: warning: schema skew$"):
                bb.BD(Path(".")).list(status="open")
        with mock.patch.object(bb.subprocess, "run", return_value=noisy), \
             contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(bb.main(["status"]), 1)
        self.assertIn("error: bd list", err.getvalue())

    def test_exit_code_kept(self):
        failed = mock.Mock(returncode=13, stdout="", stderr="assignee mismatch")
        with mock.patch.object(bb.subprocess, "run", return_value=failed):
            with self.assertRaises(bb.BDError) as cm:
                bb.BD(Path(".")).update("x-1", assignee="me", if_assignee="")
        self.assertEqual(cm.exception.returncode, bb.BD_GUARD_MISMATCH)


class SchemaGateTests(unittest.TestCase):
    """#82: bd 1.4 refuses a database at an older schema until someone consents to a one-way
    migration, and the bridge used to pass bd's whole explanation through."""

    def refusing(self, stderr: str):
        failed = mock.Mock(returncode=1, stdout="", stderr=stderr)
        return mock.patch.object(bb.subprocess, "run", return_value=failed)

    def test_both_forms_recognised(self):
        for form, text in SCHEMA_GATE.items():
            with self.subTest(form=form):
                self.assertEqual(bb.schema_gate(text), (66, 74))

    def test_other_failures_are_not_the_gate(self):
        for text in ("", "[]", "assignee mismatch", "Error: no beads database found",
                     '{"error": "invalid status: review"}'):
            with self.subTest(text=text):
                self.assertIsNone(bb.schema_gate(text))

    def test_one_line_that_leaves_the_decision_to_the_operator(self):
        for form, text in SCHEMA_GATE.items():
            with self.subTest(form=form):
                with self.refusing(text), self.assertRaises(bb.BDSchemaGate) as cm:
                    bb.BD(Path(".")).list(status="open")
                msg = str(cm.exception)
                self.assertNotIn("\n", msg)
                self.assertIn("bd list -n 0 --status open failed: beads database is at schema v66 and this bd needs v74", msg)
                self.assertIn("The operator decides, not an agent: `bd migrate schema`", msg)
                self.assertNotIn("BD_ALLOW_MIGRATE", msg)  # bd's own bypass; not the bridge's to offer
                self.assertEqual(cm.exception.returncode, 1)

    def test_main_reports_it_in_one_line(self):
        with self.refusing(SCHEMA_GATE["json"]), contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(bb.main(["status"]), 1)
        self.assertEqual(err.getvalue().count("\n"), 1, err.getvalue())
        self.assertRegex(err.getvalue(), r"^error: bd list .*failed: beads database is at schema v66 ")


class SyncRemoteTests(unittest.TestCase):
    """#49: doctor says where `bd dolt push` sends this project's beads, and fails on the template."""

    def test_template_remote_fails(self):
        for url in ("git+https://github.com/chhudson/bmad-beads-template.git",
                    "git+ssh://git@github.com/chhudson/bmad-beads-template.git",
                    "git@github.com:chhudson/bmad-beads-template.git"):
            with self.subTest(url):
                level, msg = bb.sync_remote_finding([{"name": "origin", "url": url}])
                self.assertEqual(level, "fail")
                self.assertIn("bd dolt remote remove origin", msg)

    def test_own_remote_ok(self):
        level, msg = bb.sync_remote_finding([{"name": "origin", "url": "git+https://github.com/acme/bmad-beads-template-fork.git"}])
        self.assertEqual(level, "ok")
        self.assertIn("acme/bmad-beads-template-fork", msg)

    def test_no_remote_is_local_only(self):
        self.assertEqual(bb.sync_remote_finding([])[0], "ok")
        self.assertIn("local only", bb.sync_remote_finding([])[1])

    def test_local_only_flag_wins_over_any_remote(self):
        # `bd dolt push` skips every remote under dolt.local-only, the template's included.
        level, msg = bb.sync_remote_finding([{"name": "origin", "url": "git@github.com:chhudson/bmad-beads-template.git"}], local_only=True)
        self.assertEqual(level, "ok")
        self.assertIn("dolt.local-only", msg)


class HooksFindingTests(unittest.TestCase):
    """#60: bd's hooks, and the repo hooks bd copied in, run only while core.hooksPath is .beads/hooks."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_nothing_to_say_without_beads_hooks(self):
        self.assertIsNone(bb.hooks_finding("", self.root))

    def test_verdicts(self):
        (self.root / ".beads" / "hooks").mkdir(parents=True)
        for path, level in (("", "warn"), (".husky/_", "warn"), (".beads/hooks", "ok"),
                            (str(self.root / ".beads" / "hooks"), "ok")):  # bd writes it absolute
            with self.subTest(path=path):
                self.assertEqual(bb.hooks_finding(path, self.root)[0], level)
        self.assertIn("bd hooks install --beads", bb.hooks_finding(".husky/_", self.root)[1])


class MetricsFindingTests(unittest.TestCase):
    """#63: doctor reports bd's anonymous usage metrics, read from `bd metrics` (no --json)."""

    STATUS = "Anonymous usage metrics: {}\n\nWhat we collect: the name of each bd command you run, ...\n"

    def test_off_is_ok(self):
        self.assertEqual(bb.metrics_finding(self.STATUS.format("OFF"))[0], "ok")

    def test_on_is_a_warning_with_the_way_out(self):
        level, msg = bb.metrics_finding(self.STATUS.format("ON"))
        self.assertEqual(level, "warn")
        self.assertIn("bd metrics off", msg)
        self.assertIn("SECURITY.md", msg)

    def test_unrecognised_output_says_so(self):
        for text in ("", "Error: unknown command \"metrics\"\n"):
            with self.subTest(text=text):
                level, msg = bb.metrics_finding(text)
                self.assertEqual(level, "warn")
                self.assertIn("could not tell", msg)


class NoDatabaseBD:
    """bd in a fresh clone of a bootstrapped project: .beads/config.yaml is committed, the database
    is gitignored, and `bd where` reports no database_path (#61)."""

    def run(self, *args, **kw):
        if args[0] == "where":
            return {"path": "/clone/.beads", "schema_version": 1}
        raise bb.BDError(f"bd {' '.join(args)} failed: Error: no beads database found", 1)

    def list(self, **filters):
        return self.run("list")


class SchemaGateBD:
    """bd 1.4 on a database bd 1.3 made: `bd where` still answers, and anything that opens the
    database refuses (#82)."""

    def run(self, *args, **kw):
        if args[0] == "where":
            return {"path": "/p/.beads", "database_path": "/p/.beads/embeddeddolt", "schema_version": 1}
        raise bb.BDSchemaGate(args, 66, 74, 1)

    def list(self, **filters):
        return self.run("list")


class DatabaseFindingTests(unittest.TestCase):
    """#61: doctor printed `doctor: OK` in a clone with no beads database."""

    def test_no_database_path_fails(self):
        level, msg = bb.database_finding({"path": "/clone/.beads"}, RuntimeError("no beads database found"))
        self.assertEqual(level, "fail")
        self.assertIn("bootstrap.sh", msg)

    def test_other_errors_stay_warnings(self):
        for where in ({"path": "/p/.beads", "database_path": "/p/.beads/embeddeddolt"}, None):
            with self.subTest(where=where):
                self.assertEqual(bb.database_finding(where, RuntimeError("boom"))[0], "warn")

    def test_schema_gate_fails(self):
        where = {"path": "/p/.beads", "database_path": "/p/.beads/embeddeddolt"}
        level, msg = bb.database_finding(where, bb.BDSchemaGate(("config", "get", "status.custom"), 66, 74, 1))
        self.assertEqual(level, "fail")
        self.assertTrue(msg.startswith("beads database is at schema v66"), msg)

    def doctor(self, fake: object, with_sprint_status: bool) -> tuple[int, str]:
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            files = {".beads/config.yaml": "", "_bmad/bmm/config.yaml": ""}
            if with_sprint_status:
                files["_bmad-output/implementation-artifacts/sprint-status.yaml"] = "development_status:\n  1-1-a: backlog\n"
            for path, text in files.items():
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text(text, encoding="utf-8")
            version = mock.Mock(stdout="bd version 1.3.1 (Homebrew)\n", returncode=0)
            out = io.StringIO()
            with mock.patch.object(bb, "BD", lambda *a, **k: fake), \
                    mock.patch.object(bb, "project_root", lambda: root), \
                    mock.patch.object(bb.shutil, "which", lambda _: "/usr/local/bin/bd"), \
                    mock.patch.object(bb.subprocess, "run", lambda *a, **k: version), \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                code = bb.main(["doctor"])
        return code, out.getvalue()

    def test_doctor_fails_in_a_clone_without_a_database(self):
        # Without sprint-status.yaml, doctor used to print `doctor: OK`; with it, it died in load_index.
        for with_sprint_status in (False, True):
            with self.subTest(with_sprint_status=with_sprint_status):
                code, out = self.doctor(NoDatabaseBD(), with_sprint_status)
                self.assertEqual(code, 1, out)
                self.assertIn("✗ no beads database here", out)
                self.assertIn("doctor: 1 hard failure(s)", out)

    def test_doctor_fails_when_bd_refuses_the_schema(self):
        # #82: doctor said OK, with bd's whole refusal as a warning, while sync and claim failed hard.
        for with_sprint_status in (False, True):
            with self.subTest(with_sprint_status=with_sprint_status):
                code, out = self.doctor(SchemaGateBD(), with_sprint_status)
                self.assertEqual(code, 1, out)
                self.assertIn("✗ beads database is at schema v66 and this bd needs v74", out)
                self.assertIn("doctor: 1 hard failure(s)", out)


class OverrideTests(unittest.TestCase):
    """#25: bmad-build-auto runs the same build unattended, so it carries the same rules."""

    CUSTOM = Path(__file__).resolve().parent.parent / "_bmad" / "custom"

    def load(self, name: str) -> dict:
        return tomllib.loads((self.CUSTOM / f"{name}.toml").read_text(encoding="utf-8"))["workflow"]

    def test_build_auto_facts_match_build(self):
        build, auto = self.load("bmad-build"), self.load("bmad-build-auto")
        missing = [f for f in build["persistent_facts"] if f not in auto["persistent_facts"]]
        self.assertEqual(missing, [], "bmad-build-auto.toml is missing facts from bmad-build.toml")

    def test_build_auto_on_complete(self):
        on_complete = self.load("bmad-build-auto")["on_complete"]
        for step in ("bmad_beads.py sync", "bd dolt push", "--status blocked"):
            self.assertIn(step, on_complete)

    def test_freeform_build_skips_the_claim(self):
        # #52: bmad-build's freeform route never sets story_key; the guard must say what then.
        guard = self.load("bmad-build")["activation_steps_append"][0]
        self.assertIn("leaves `story_key` unset", guard)
        self.assertIn("skip this claim", guard)


class TomlSyntaxTests(unittest.TestCase):
    """#29: BMAD silently skips an override it cannot parse, so a typo would switch the bridge off unnoticed."""

    def test_overrides_and_formulas_parse(self):
        root = Path(__file__).resolve().parent.parent
        files = [*sorted((root / "_bmad" / "custom").glob("*.toml")), *sorted((root / ".beads" / "formulas").glob("*.toml"))]
        self.assertTrue(files)
        for f in files:
            with self.subTest(f.name):
                tomllib.loads(f.read_text(encoding="utf-8"))


class PlanningMoleculeTests(unittest.TestCase):
    """#26: planning overrides find their molecule step by label, never by title."""

    ROOT = Path(__file__).resolve().parent.parent

    def test_every_step_labelled_with_its_id(self):
        formula = tomllib.loads((self.ROOT / ".beads" / "formulas" / "bmad-planning.formula.toml").read_text(encoding="utf-8"))
        for step in formula["steps"]:
            self.assertIn(f"bmad-step:{step['id']}", step.get("labels", []), step["id"])

    def test_overrides_match_by_label(self):
        for phase, skill in (("brief", "bmad-product-brief"), ("prd", "bmad-prd"), ("architecture", "bmad-architecture")):
            wf = tomllib.loads((self.ROOT / "_bmad" / "custom" / f"{skill}.toml").read_text(encoding="utf-8"))["workflow"]
            text = " ".join(wf["activation_steps_append"])
            self.assertIn(f"--label bmad-step:{phase}", text, skill)
            self.assertNotIn("title contains", text, skill)


class BmadVersionTests(unittest.TestCase):
    def test_reads_installation_version_not_a_module_version(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "_bmad" / "_config").mkdir(parents=True)
            self.assertIsNone(bb.bmad_version(root))
            (root / "_bmad" / "_config" / "manifest.yaml").write_text(
                "installation:\n  installDate: x\n  version: 6.12.0\nmodules:\n  - name: core\n    version: 9.9.9\n",
                encoding="utf-8")
            self.assertEqual(bb.bmad_version(root), "6.12.0")


class RankTests(unittest.TestCase):
    def test_vocab(self):
        self.assertLess(bb.BMAD_RANK["ready-for-dev"], bb.BMAD_RANK["in-progress"])
        self.assertEqual(bb.BMAD_TO_BD["done"], "closed")
        self.assertIsNone(bb.BMAD_RANK.get("awaiting-operator"))  # unknown → pass-through


# ----------------------------------------------------------------------------
# FakeBD: an in-memory stand-in for the `BD` wrapper, so the commands run without a `bd` binary.
# ----------------------------------------------------------------------------
class FakeBD:
    def __init__(self):
        self.issues: dict[str, dict] = {}
        self.calls: list[tuple] = []  # every mutation that reached the store
        self.fail_list: dict[str, str] = {}  # status -> error text its `list` raises
        self.dry_run = False
        self.actor = "me"
        self._n = 0

    # --- test setup helpers ---
    def add(self, title: str, status: str = "open", type: str = "task", labels=(), metadata=None,
            assignee: str = "", blocked_by=()) -> str:
        self._n += 1
        iid = f"bd-{self._n}"
        self.issues[iid] = {"id": iid, "title": title, "status": status, "issue_type": type,
                            "labels": list(labels), "metadata": metadata or {}, "assignee": assignee,
                            "dependencies": [{"depends_on_id": b, "type": "blocks"} for b in blocked_by]}
        return iid

    def story(self, key: str, epic: int, **kw) -> str:
        ref = ".".join(key.split("-")[:2])
        return self.add(f"Story {ref}: {key}", labels=[bb.LABEL_STORY, f"epic-{epic}"],
                        metadata={bb.META_STORY_KEY: key, "bmad_epic": epic}, **kw)

    def epic(self, num: int, **kw) -> str:
        return self.add(f"Epic {num}: E{num}", type="epic", labels=[bb.LABEL_EPIC, f"epic-{num}"],
                        metadata={bb.META_EPIC_KEY: f"epic-{num}", "bmad_epic": num}, **kw)

    def gate(self, num: int, blocked_by=(), **kw) -> str:
        return self.add(f"Epic {num} complete", labels=["epic-gate", f"epic-{num}"],
                        metadata={bb.META_GATE_KEY: f"epic-{num}", "bmad_epic": num}, blocked_by=blocked_by, **kw)

    def mutations(self, verb: str) -> list[tuple]:
        return [c for c in self.calls if c[0] == verb]

    # --- the BD interface ---
    def list(self, status: str) -> list[dict]:
        if status in self.fail_list:
            raise RuntimeError(f"bd list --status {status} failed: {self.fail_list[status]}")
        return [json.loads(json.dumps(i)) for i in self.issues.values() if i["status"] == status]

    def ready_ids(self) -> set[str]:
        return {i["id"] for i in self.issues.values()
                if i["status"] == "open" and i["issue_type"] == "task" and bb.LABEL_STORY in i["labels"]
                and all(self.issues.get(d["depends_on_id"], {}).get("status") == "closed" for d in i["dependencies"])}

    def show(self, issue_id: str) -> dict | None:
        return self.issues.get(issue_id)

    def run(self, *args, **kw):
        return ""

    def _mutate(self, *call) -> bool:
        self.calls.append(call)
        return not self.dry_run

    def create(self, title: str, **kw) -> str | None:
        if not self._mutate("create", title, kw):
            return None
        iid = self.add(title, type=kw.get("type", "task"), labels=[x for x in kw.get("labels", "").split(",") if x],
                       metadata=json.loads(kw.get("metadata") or "{}"))
        return iid

    def update(self, issue_id: str, **kw) -> None:
        i = self.issues[issue_id]
        # bd 1.3 semantics, as observed: --claim is atomic and idempotent for the holder;
        # --if-assignee mismatch writes nothing and exits 13.
        if kw.get("claim") and i["assignee"] and i["assignee"] != self.actor:
            raise bb.BDError(f"bd update {issue_id} --claim failed: issue already claimed by {i['assignee']}", 1)
        if kw.get("claim") and i["status"] == "in_progress" and not i["assignee"]:
            raise bb.BDError(f"bd update {issue_id} --claim failed: issue not claimable: status in_progress", 1)
        if "if_assignee" in kw and i["assignee"] != kw["if_assignee"]:
            raise bb.BDError(f"bd update {issue_id} failed: assignee mismatch", bb.BD_GUARD_MISMATCH)
        if not self._mutate("update", issue_id, kw):
            return
        if kw.get("claim"):
            i["assignee"], i["status"] = self.actor, "in_progress"
        for k in ("status", "title", "assignee"):
            if k in kw:
                i[k] = kw[k]

    def close(self, issue_id: str, reason: str, actor: str | None = None) -> None:
        i = self.issues[issue_id]
        if i["assignee"] and i["assignee"] != (actor or self.actor):  # bd ≥ 1.3
            raise bb.BDError(f"bd close {issue_id} failed: cannot close {issue_id}: assignee is "
                             f"\"{i['assignee']}\", actor is \"{actor or self.actor}\"", 1)
        if self._mutate("close", issue_id, reason):
            self.issues[issue_id]["status"] = "closed"

    def reopen(self, issue_id: str, reason: str) -> None:
        if self._mutate("reopen", issue_id, reason):
            self.issues[issue_id]["status"] = "open"

    def dep_add(self, dependent: str, blocker: str) -> None:
        if self._mutate("dep_add", dependent, blocker):
            self.issues[dependent]["dependencies"].append({"depends_on_id": blocker, "type": "blocks"})


class CommandTestCase(unittest.TestCase):
    """Runs `bb.main([...])` against a FakeBD in a temp project root."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.bd = FakeBD()
        def factory(cwd, dry_run=False, verbose=False, actor=None):
            self.bd.dry_run, self.bd.actor_arg = dry_run, actor
            self.bd.actor = actor or "me"  # what bd would resolve from BEADS_ACTOR / git / USER
            return self.bd
        patches = [mock.patch.object(bb, "BD", factory), mock.patch.object(bb, "project_root", lambda: self.root)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.tmp.cleanup)

    def main(self, *argv: str) -> int:
        self.out, self.err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err):
            return bb.main(list(argv))


SYNC_YAML = """development_status:
  epic-1: {e1}
  1-1-a: {s11}
  1-2-b: {s12}
  epic-1-retrospective: optional
"""


class SyncCommandTests(CommandTestCase):
    def write(self, e1="backlog", s11="backlog", s12="backlog") -> Path:
        p = self.root / "sprint-status.yaml"
        p.write_text(SYNC_YAML.format(e1=e1, s11=s11, s12=s12), encoding="utf-8")
        return p

    def sync(self, *extra: str) -> int:
        return self.main("sync", "--status-file", str(self.root / "sprint-status.yaml"), *extra)

    def yaml(self) -> dict[str, str]:
        return bb.SprintStatus(self.root / "sprint-status.yaml").entries()

    def test_forward_moves_bmad_to_beads(self):
        a = self.bd.story("1-1-a", 1)
        b = self.bd.story("1-2-b", 1)
        self.write(e1="in-progress", s11="done", s12="in-progress")
        self.assertEqual(self.sync(), 0)
        self.assertEqual(self.bd.issues[a]["status"], "closed")
        self.assertEqual(self.bd.issues[b]["status"], "in_progress")

    def test_forward_moves_beads_to_bmad(self):
        self.bd.story("1-1-a", 1)
        self.bd.story("1-2-b", 1, status="in_progress")
        self.write()
        self.sync()
        self.assertEqual(self.yaml()["1-1-a"], "ready-for-dev")
        self.assertEqual(self.yaml()["1-2-b"], "in-progress")

    def test_review_send_back(self):
        a = self.bd.story("1-1-a", 1, status="review", assignee="me")
        self.bd.story("1-2-b", 1)
        self.write(e1="in-progress", s11="in-progress")
        self.sync()
        self.assertEqual(self.bd.issues[a]["status"], "in_progress")
        self.assertEqual(self.yaml()["1-1-a"], "in-progress")

    def test_epic_milestone_and_epic_bead_close(self):
        e = self.bd.epic(1)
        a = self.bd.story("1-1-a", 1, status="closed")
        b = self.bd.story("1-2-b", 1, status="review")
        g = self.bd.gate(1, blocked_by=(a, b))
        self.write(e1="in-progress", s11="done", s12="done")
        self.sync()
        self.assertEqual(self.bd.issues[b]["status"], "closed")
        self.assertEqual(self.bd.issues[g]["status"], "closed")
        self.assertEqual(self.bd.issues[e]["status"], "closed")
        self.assertEqual(self.yaml()["epic-1"], "done")

    def test_epic_row_lifts_to_in_progress(self):
        self.bd.story("1-1-a", 1, status="in_progress")
        self.bd.story("1-2-b", 1)
        self.write()
        self.sync()
        self.assertEqual(self.yaml()["epic-1"], "in-progress")
        self.assertEqual(self.yaml()["epic-1-retrospective"], "optional")

    def test_blocked_and_deferred_beads_are_left_alone(self):
        # #21: build-auto marks a bead `blocked`; the yaml row still reads in-progress.
        a = self.bd.story("1-1-a", 1, status="blocked", assignee="me")
        b = self.bd.story("1-2-b", 1, status="deferred")
        self.write(e1="in-progress", s11="in-progress", s12="ready-for-dev")
        self.sync()
        self.assertEqual(self.bd.calls, [])
        self.assertEqual((self.bd.issues[a]["status"], self.bd.issues[b]["status"]), ("blocked", "deferred"))
        self.assertEqual(self.yaml()["1-1-a"], "in-progress")

    def test_done_closes_a_story_someone_else_holds(self):
        # bd 1.3 refuses to close another actor's bead; code-review often runs as someone
        # other than the builder. Found by the upstream canary.
        a = self.bd.story("1-1-a", 1, status="review", assignee="alice")
        self.bd.story("1-2-b", 1)
        self.write(e1="in-progress", s11="done")
        self.assertEqual(self.sync(), 0, self.err.getvalue())
        self.assertEqual(self.bd.issues[a]["status"], "closed")

    def test_done_still_closes_a_blocked_bead(self):
        a = self.bd.story("1-1-a", 1, status="blocked")
        self.bd.story("1-2-b", 1)
        self.write(s11="done")
        self.sync()
        self.assertEqual(self.bd.issues[a]["status"], "closed")

    def test_epic_row_reopens_when_a_story_is_added(self):
        # #23: epic-1 was done; correct-course added 1-2-b and sprint-planning gave it a row.
        self.bd.story("1-1-a", 1, status="closed")
        self.bd.story("1-2-b", 1)
        self.write(e1="done", s11="done", s12="backlog")
        self.sync()
        self.assertEqual(self.yaml()["epic-1"], "in-progress")

    def test_dry_run_writes_nothing(self):
        self.bd.story("1-1-a", 1)
        self.bd.story("1-2-b", 1)
        p = self.write(s12="done")
        before = p.read_text(encoding="utf-8")
        self.assertEqual(self.sync("--dry-run"), 0)
        self.assertEqual(p.read_text(encoding="utf-8"), before)
        self.assertTrue(all(i["status"] == "open" for i in self.bd.issues.values()))


IMPORT_EPICS = """## Epic 1: Foundations

### Story 1.1: Schema exists

As a dev.

### Story 1.2: Seed data

**Depends on:** 1.1

As a dev.

## Epic 2: Serving

**Depends on:** Epic 1

### Story 2.1: Read endpoint

As an analyst.
"""


class ImportCase(CommandTestCase):
    def setUp(self):
        super().setUp()
        self.epics = self.root / "epics.md"
        self.epics.write_text(IMPORT_EPICS, encoding="utf-8")

    def imp(self) -> int:
        return self.main("import", "--epics", str(self.epics))

    def by_title(self, title: str) -> dict:
        return next(i for i in self.bd.issues.values() if i["title"] == title)

    def blockers(self, title: str) -> set[str]:
        return {self.bd.issues[d["depends_on_id"]]["title"] for d in self.by_title(title)["dependencies"]}


class ImportCommandTests(ImportCase):
    def test_first_import(self):
        self.assertEqual(self.imp(), 0)
        self.assertEqual(len(self.bd.mutations("create")), 6)  # 2 epics, 3 stories, 1 milestone
        self.assertEqual(self.blockers("Story 1.2: Seed data"), {"Story 1.1: Schema exists"})

    def test_schema_gate_stops_the_import(self):
        # #82: a refused `dep add` was printed and skipped, once per dependency, before `done:`.
        gate = bb.BDSchemaGate(("dep", "add"), 66, 74, 1)
        with mock.patch.object(self.bd, "dep_add", side_effect=gate):
            self.assertEqual(self.imp(), 1)
        self.assertNotIn("done:", self.out.getvalue())
        self.assertEqual(self.err.getvalue().count("schema v66"), 1, self.err.getvalue())

    def test_rerun_is_idempotent(self):
        self.imp()
        self.bd.calls.clear()
        self.assertEqual(self.imp(), 0)
        self.assertEqual(self.bd.calls, [])

    def test_retitle_updates_title_only(self):
        self.imp()
        self.bd.calls.clear()
        # Same slug (so same story key), different title text.
        self.epics.write_text(IMPORT_EPICS.replace("Schema exists", "Schema Exists!"), encoding="utf-8")
        self.imp()
        self.assertEqual(self.bd.calls, [("update", self.by_title("Story 1.1: Schema Exists!")["id"],
                                          {"title": "Story 1.1: Schema Exists!"})])

    def test_failed_list_aborts_before_creating(self):
        # #20: a failing `bd list --status open` used to be swallowed, so every open story
        # looked new and was created again.
        self.imp()
        self.bd.calls.clear()
        self.bd.fail_list["open"] = "Error: database is locked"
        self.assertEqual(self.imp(), 1)
        self.assertIn("database is locked", self.err.getvalue())
        self.assertEqual(self.bd.calls, [])

    def test_unconfigured_review_status_tolerated(self):
        self.bd.fail_list["review"] = 'Error: invalid status "review" (valid: open, in_progress, blocked, deferred, closed)'
        self.assertEqual(self.imp(), 0)

    def test_epic_dependency_goes_through_milestone(self):
        self.imp()
        self.assertEqual(self.blockers("Epic 1 complete"), {"Story 1.1: Schema exists", "Story 1.2: Seed data"})
        self.assertEqual(self.blockers("Story 2.1: Read endpoint"), {"Epic 1 complete"})


class ImportReopenTests(ImportCase):
    """#23: a story added to a finished epic re-blocks the epics that depend on it."""

    def test_new_story_reopens_milestone_and_epic(self):
        self.imp()
        for t in ("Story 1.1: Schema exists", "Story 1.2: Seed data", "Epic 1 complete", "Epic 1: Foundations"):
            self.bd.issues[self.by_title(t)["id"]]["status"] = "closed"
        self.assertIn(self.by_title("Story 2.1: Read endpoint")["id"], self.bd.ready_ids())
        self.bd.calls.clear()
        self.epics.write_text(IMPORT_EPICS.replace("## Epic 2", "### Story 1.3: Late addition\n\nAs a dev.\n\n## Epic 2"),
                              encoding="utf-8")
        self.assertEqual(self.imp(), 0)
        self.assertEqual({c[1] for c in self.bd.mutations("reopen")},
                         {self.by_title("Epic 1 complete")["id"], self.by_title("Epic 1: Foundations")["id"]})
        self.assertIn("Story 1.3: Late addition", self.blockers("Epic 1 complete"))
        self.assertNotIn(self.by_title("Story 2.1: Read endpoint")["id"], self.bd.ready_ids())
        self.assertIn("Epic 1 reopened", self.out.getvalue())

    def test_no_reopen_without_a_new_story(self):
        self.imp()
        self.bd.issues[self.by_title("Epic 1 complete")["id"]]["status"] = "closed"
        self.bd.calls.clear()
        self.imp()
        self.assertEqual(self.bd.mutations("reopen"), [])


class ImportEdgeCaseTests(CommandTestCase):
    def setUp(self):
        super().setUp()
        self.epics = self.root / "epics.md"
        self.epics.write_text(EDGE_EPICS, encoding="utf-8")
        self.assertEqual(self.main("import", "--epics", str(self.epics)), 0)
        self.ids = {i["title"]: i["id"] for i in self.bd.issues.values()}

    def test_no_edge_added_twice(self):
        edges = self.bd.mutations("dep_add")
        self.assertEqual(len(edges), len(set(edges)))

    def test_story_level_epic_dependency_goes_through_milestone(self):
        gate = self.ids["Epic 1 complete"]
        self.assertIn(("dep_add", self.ids["Story 2.1: Three"], gate), self.bd.calls)
        self.assertIn(("dep_add", self.ids["Story 3.1: Four"], gate), self.bd.calls)
        self.assertIn(("dep_add", self.ids["Story 4.1: Five"], gate), self.bd.calls)  # story-level only
        self.assertIn(("dep_add", gate, self.ids["Story 1.1: One"]), self.bd.calls)


class ClaimCommandTests(CommandTestCase):
    def claim(self, key: str = "1-1-a", *extra: str) -> int:
        return self.main("claim", key, "--actor", "me", *extra)

    def test_unknown_key_refused(self):
        self.assertEqual(self.claim("9-9-nope"), 1)

    def test_closed_refused(self):
        self.bd.story("1-1-a", 1, status="closed")
        self.assertEqual(self.claim(), 1)
        self.assertIn("already closed", self.err.getvalue())

    def test_held_by_another_refused(self):
        self.bd.story("1-1-a", 1, status="in_progress", assignee="them")
        self.assertEqual(self.claim(), 1)
        self.assertIn("already claimed by them", self.err.getvalue())
        self.assertEqual(self.bd.calls, [])

    def test_schema_gate_is_not_a_claim_conflict(self):
        # #82: the gate can engage mid-session, at the claim itself; "pick another story" is wrong then.
        self.bd.story("1-1-a", 1)
        with mock.patch.object(self.bd, "update", side_effect=bb.BDSchemaGate(("update",), 66, 74, 1)):
            self.assertEqual(self.claim(), 1)
        self.assertIn("schema v66", self.err.getvalue())
        self.assertNotIn("pick another story", self.err.getvalue())

    def test_open_but_assigned_to_another_refused(self):
        self.bd.story("1-1-a", 1, assignee="them")
        self.assertEqual(self.claim(), 1)
        self.assertEqual(self.bd.calls, [])

    def test_unassigned_in_progress_is_claimed(self):
        # #24: sync promoted it from yaml without a claim; it used to be "resumed" unclaimed.
        a = self.bd.story("1-1-a", 1, status="in_progress")
        self.assertEqual(self.claim(), 0)
        self.assertEqual(self.bd.calls, [("update", a, {"assignee": "me", "if_assignee": ""})])
        self.assertEqual(self.bd.issues[a]["assignee"], "me")

    def test_unassigned_in_progress_lost_race_refused(self):
        a = self.bd.story("1-1-a", 1, status="in_progress")
        real = bb.load_index
        def stale(bd):  # another agent assigns it between our read and our write
            idx = real(bd)
            self.bd.issues[a]["assignee"] = "them"
            return idx
        with mock.patch.object(bb, "load_index", stale):
            self.assertEqual(self.claim(), 1)
        self.assertIn("claimed by someone else", self.err.getvalue())
        self.assertEqual(self.bd.issues[a]["assignee"], "them")

    def test_actor_passed_to_bd(self):
        self.bd.story("1-1-a", 1)
        self.claim()
        self.assertEqual(self.bd.actor_arg, "me")

    def test_review_refused(self):
        self.bd.story("1-1-a", 1, status="review")
        self.assertEqual(self.claim(), 1)
        self.assertIn("in review", self.err.getvalue())

    def test_blocked_refused(self):
        self.bd.story("1-1-a", 1, status="blocked")
        self.assertEqual(self.claim(), 1)
        self.assertIn("marked blocked", self.err.getvalue())

    def test_not_ready_refused(self):
        blocker = self.bd.story("1-0-z", 1)
        self.bd.story("1-1-a", 1, blocked_by=(blocker,))
        self.assertEqual(self.claim(), 1)
        self.assertIn("NOT ready", self.err.getvalue())
        self.assertEqual(self.bd.calls, [])

    def test_ready_and_unclaimed_is_claimed(self):
        a = self.bd.story("1-1-a", 1)
        self.assertEqual(self.claim(), 0)
        self.assertEqual(self.bd.mutations("update"), [("update", a, {"claim": True})])
        self.assertEqual(self.bd.issues[a]["assignee"], "me")

    def test_resume_own_claim(self):
        self.bd.story("1-1-a", 1, status="in_progress", assignee="me")
        self.assertEqual(self.claim(), 0)
        self.assertIn("resuming", self.out.getvalue())


if __name__ == "__main__":
    unittest.main(verbosity=1)
