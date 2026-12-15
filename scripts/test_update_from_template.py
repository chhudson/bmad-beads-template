#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Tests for update_from_template.py against a throwaway template repo with two releases.
Run: uv run scripts/test_update_from_template.py"""
from __future__ import annotations

import contextlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import update_from_template as uft  # noqa: E402

V1 = {
    "README.md": "# bmad-beads-template\n",
    "AGENTS.md": "# Agents\n\nRule one.\n\nPlanning line.\n\nRule three.\n",
    "Taskfile.yml": "tasks:\n  test:\n    cmds: [old]\n\n  push:\n    cmds: [bd dolt push]\n",
    ".claude/settings.json": json.dumps({"hooks": {"SessionStart": [{"matcher": "", "hooks": [
        {"type": "command", "command": "bd prime --hook-json"}]}]}}, indent=2) + "\n",
    "scripts/bridge.py": "PRIORITY = 2\n\n\ndef run():\n    return 'v1'\n",
    "_bmad/custom/bmad-prd.toml": 'persistent_facts = [\n  "fact a",\n]\n\non_complete = "v1"\n',
    "scripts/untouched.sh": "echo v1\n",
    "scripts/retired.py": "x = 1\n",
    "UPGRADING.md": "# Upgrading\n",
    "CLAUDE.md": "# Project instructions\n",
    ".gitignore": ".venv/\n",
    "LICENSE": "MIT License\n\nCopyright (c) 2026 Template Author\n",
}
V2 = {
    **{k: v for k, v in V1.items() if k != "scripts/retired.py"},
    "AGENTS.md": "# Agents\n\nRule one.\n\nPlanning line. Find steps by label.\n\nRule three.\n",
    "Taskfile.yml": "tasks:\n  test:\n    cmds: [new]\n\n  canary:\n    cmds: [canary]\n\n  push:\n    cmds: [bd dolt push]\n",
    ".claude/settings.json": json.dumps({"permissions": {"allow": ["Bash(bd ready:*)"]}, "hooks": {"SessionStart": [
        {"matcher": "", "hooks": [{"type": "command", "command": "bd prime --hook-json"}]}]}}, indent=2) + "\n",
    "scripts/bridge.py": "PRIORITY = 2\n\n\ndef run():\n    return 'v2'\n",
    "_bmad/custom/bmad-prd.toml": 'persistent_facts = [\n  "fact a",\n]\n\non_complete = "v2"\n',
    "scripts/untouched.sh": "echo v2\n",
    "scripts/canary.py": "print('new')\n",
    "README.md": "# bmad-beads-template\n\nNew template docs.\n",
    "CLAUDE.md": "# Project instructions\n\nNew template text.\n",
    ".gitignore": ".venv/\n.template-update/\n",
    "LICENSE": "MIT License\n\nCopyright (c) 2026-2027 Template Author\n",
    "UPGRADING.md": "# Upgrading\n\n## v0.2.0\n\n- bump bd\n\n## v0.1.0\n\n- first\n",
}


def sh(*cmd: str, cwd: Path) -> str:
    return subprocess.run(cmd, cwd=cwd, check=True, capture_output=True, text=True).stdout


def write_tree(root: Path, files: dict[str, str]) -> None:
    for path, text in files.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(text, encoding="utf-8")


def init_repo(root: Path) -> None:
    sh("git", "init", "-q", "-b", "main", cwd=root)
    sh("git", "config", "user.email", "t@example.invalid", cwd=root)
    sh("git", "config", "user.name", "t", cwd=root)


def commit(root: Path, msg: str) -> None:
    sh("git", "add", "-A", cwd=root)
    sh("git", "commit", "-q", "-m", msg, cwd=root)


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        tmp = Path(self.tmp.name)
        self.tmpl, self.proj = tmp / "template", tmp / "project"
        self.tmpl.mkdir()
        self.proj.mkdir()
        init_repo(self.tmpl)
        write_tree(self.tmpl, V1)
        commit(self.tmpl, "v1")
        sh("git", "tag", "v0.1.0", cwd=self.tmpl)
        for path in set(V1) - set(V2):
            (self.tmpl / path).unlink()
        write_tree(self.tmpl, V2)
        commit(self.tmpl, "v2")
        sh("git", "tag", "v0.2.0", cwd=self.tmpl)

        # The project: made from v0.1.0, then customised (and bd reformatted settings.json).
        init_repo(self.proj)
        write_tree(self.proj, V1)
        write_tree(self.proj, {
            "README.md": "# acme\n",
            ".gitignore": ".venv/\n# added by bd init\n.dolt/\n",
            "AGENTS.md": V1["AGENTS.md"].replace("Planning line.", "Planning line. ACME: Jira keys."),
            "Taskfile.yml": V1["Taskfile.yml"] + "\n  dev:\n    cmds: [npm run dev]\n",
            ".claude/settings.json": json.dumps({"hooks": {"SessionStart": [{"hooks": [
                {"command": "bd prime --hook-json", "type": "command"}], "matcher": ""}]},
                "permissions": {"allow": ["Bash(npm test:*)"]}}, indent=2, sort_keys=True),
            "scripts/bridge.py": V1["scripts/bridge.py"].replace("PRIORITY = 2", "PRIORITY = 1  # ACME"),
            "_bmad/custom/bmad-prd.toml": V1["_bmad/custom/bmad-prd.toml"].replace('  "fact a",\n', '  "fact a",\n  "ACME fact",\n'),
        })
        commit(self.proj, "project")
        cwd = Path.cwd()
        os.chdir(self.proj)
        self.addCleanup(os.chdir, cwd)

    def run_update(self, *args: str) -> int:
        self.out = io.StringIO()
        with contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.out):
            return uft.main(["--source", str(self.tmpl), "--no-checks", *args])

    def read(self, path: str) -> str:
        return (self.proj / path).read_text(encoding="utf-8")

    def work_dir(self) -> Path:
        return next((self.proj / uft.WORK_DIR).iterdir())

    def test_full_update(self):
        code = self.run_update()
        out = self.out.getvalue()
        self.assertIn("v0.1.0 → v0.2.0", out)
        # untouched → replaced; new → added; removed → kept
        self.assertEqual(self.read("scripts/untouched.sh"), "echo v2\n")
        self.assertEqual(self.read("scripts/canary.py"), "print('new')\n")
        self.assertEqual(self.read("scripts/retired.py"), "x = 1\n")
        self.assertIn("removed upstream, kept", out)
        # customised + changed elsewhere → merged, both sides kept
        self.assertIn("PRIORITY = 1  # ACME", self.read("scripts/bridge.py"))
        self.assertIn("return 'v2'", self.read("scripts/bridge.py"))
        self.assertIn('"ACME fact"', self.read("_bmad/custom/bmad-prd.toml"))
        self.assertIn('on_complete = "v2"', self.read("_bmad/custom/bmad-prd.toml"))
        self.assertIn("dev:", self.read("Taskfile.yml"))
        self.assertIn("canary:", self.read("Taskfile.yml"))
        # project-owned never touched
        self.assertEqual(self.read("README.md"), "# acme\n")
        self.assertEqual(self.read("CLAUDE.md"), "# Project instructions\n")  # even untouched
        self.assertEqual(self.read("LICENSE"), V1["LICENSE"])  # #62: untouched since the base, still not updated
        self.assertNotIn("LICENSE", out)
        self.assertEqual(self.read(uft.VERSION_FILE), "v0.2.0\n")
        # conflict: local file untouched, three versions saved, exit 2
        self.assertEqual(code, 2)
        self.assertIn("ACME: Jira keys.", self.read("AGENTS.md"))
        self.assertNotIn("<<<<<<<", self.read("AGENTS.md"))
        conflicts = self.work_dir() / "conflicts"
        self.assertTrue((conflicts / "AGENTS.md.base").is_file())
        self.assertIn("Find steps by label", (conflicts / "AGENTS.md.template").read_text())
        self.assertIn("ACME", (conflicts / "AGENTS.md.local").read_text())
        self.assertIn("`AGENTS.md`", (self.work_dir() / "CONFLICTS.md").read_text())
        # every changed file backed up
        self.assertIn("ACME", (self.work_dir() / "backup" / "scripts" / "bridge.py").read_text())
        # upgrade notes: only releases after the base
        self.assertIn("bump bd", out)
        self.assertNotIn("- first", out)

    def test_gitignore_union_merged(self):
        # bd init appends to .gitignore; so does the template. Both belong.
        self.run_update()
        self.assertEqual(set(self.read(".gitignore").splitlines()), {".venv/", "# added by bd init", ".dolt/", ".template-update/"})

    def test_second_run_not_blocked_by_its_own_backups(self):
        self.run_update()
        subprocess.run(["git", "checkout", "AGENTS.md"], cwd=self.proj)  # say the conflict is resolved
        (self.proj / ".gitignore").write_text(".venv/\n")  # and the team never ignored the work dir
        sh("git", "add", "-A", "--", ".", ":!" + uft.WORK_DIR, cwd=self.proj)
        sh("git", "commit", "-q", "-m", "update", cwd=self.proj)
        self.assertTrue((self.proj / uft.WORK_DIR).is_dir())
        self.run_update()
        self.assertIn("already up to date", self.out.getvalue())

    def test_undo_restores_exactly(self):
        before = {p: (self.proj / p).read_bytes() for p in sh("git", "ls-files", cwd=self.proj).split()}
        (self.proj / "notes.txt").write_text("mine, untracked\n")  # must survive the undo
        self.run_update("--allow-dirty")
        (self.proj / "AGENTS.md").write_text("resolved by hand\n")  # /update-template resolves the conflict
        sh("bash", str(self.work_dir() / "undo.sh"), cwd=self.proj)
        self.assertEqual({p: (self.proj / p).read_bytes() for p in before}, before)
        self.assertFalse((self.proj / "scripts" / "canary.py").exists())
        self.assertFalse((self.proj / uft.VERSION_FILE).exists())
        self.assertEqual(self.read("notes.txt"), "mine, untracked\n")

    def test_report_written(self):
        self.run_update()
        report = (self.work_dir() / "REPORT.md").read_text()
        self.assertIn("v0.1.0 → v0.2.0", report)
        self.assertIn("removed upstream, kept", report)
        self.assertIn("bump bd", report)
        self.assertIn("undo.sh", report)

    def test_non_tag_ref_recorded_as_commit(self):
        self.run_update("--ref", "main")
        sha = sh("git", "rev-parse", "main", cwd=self.tmpl).strip()
        self.assertEqual(self.read(uft.VERSION_FILE).strip(), sha)

    def test_check_flags_broken_files(self):
        (self.proj / "bad.json").write_text('{"a": 1, "a": 2}')
        self.assertEqual(self.run_update("--check", "bad.json"), 1)
        self.assertEqual(self.run_update("--check", ".claude/settings.json"), 0)

    def test_json_keeps_local_key_order_and_newline(self):
        # #46: bd writes settings.json with sorted keys and no trailing newline; the merge
        # must not swap in the template's ordering and turn a one-block change into a rewrite.
        self.run_update()
        text = self.read(".claude/settings.json")
        self.assertLess(text.index('"command"'), text.index('"type"'))
        self.assertLess(text.index('"hooks"'), text.index('"permissions"'))
        self.assertFalse(text.endswith("\n"))

    def test_settings_json_merged_structurally(self):
        # A line merge of this file exits 0 but produces two `permissions` keys.
        self.run_update()
        data = json.loads(self.read(".claude/settings.json"), object_pairs_hook=uft._no_dupes)
        self.assertEqual(sorted(data["permissions"]["allow"]), ["Bash(bd ready:*)", "Bash(npm test:*)"])
        self.assertEqual(len(data["hooks"]["SessionStart"]), 1)

    def test_line_merge_of_json_is_caught(self):
        base, local, new = (V1[".claude/settings.json"].encode(), self.read(".claude/settings.json").encode(),
                            V2[".claude/settings.json"].encode())
        merged, clean = uft.merge_text(base, local, new)
        if clean:  # git calls it clean; validate() must not
            self.assertIsNotNone(uft.validate(".claude/settings.json", merged))

    def test_ignored_and_skipped_left_alone(self):
        (self.proj / uft.IGNORE_FILE).write_text("# ours\nscripts/untouched.sh\n")
        commit(self.proj, "ignore")
        self.run_update("--skip", "Taskfile.yml")
        self.assertEqual(self.read("scripts/untouched.sh"), "echo v1\n")
        self.assertNotIn("canary:", self.read("Taskfile.yml"))
        self.assertIn("changed upstream (review by hand)", self.out.getvalue())

    def test_deleted_license_stays_deleted(self):
        # #62: bootstrap removes the template's LICENSE from a new project; no update brings it back.
        (self.proj / "LICENSE").unlink()
        commit(self.proj, "drop the template's licence")
        self.run_update()
        self.assertFalse((self.proj / "LICENSE").exists())
        self.assertNotIn("LICENSE", self.out.getvalue())

    def test_dirty_tree_refused(self):
        (self.proj / "AGENTS.md").write_text("dirty\n")
        self.assertEqual(self.run_update(), 1)
        self.assertIn("uncommitted changes", self.out.getvalue())
        self.assertFalse((self.proj / "scripts" / "canary.py").exists())

    def test_dry_run_writes_nothing(self):
        before = sh("git", "status", "--porcelain", "--untracked-files=all", cwd=self.proj)
        self.assertEqual(self.run_update("--dry-run"), 0)
        self.assertEqual(sh("git", "status", "--porcelain", "--untracked-files=all", cwd=self.proj), before)
        self.assertIn("CONFLICT", self.out.getvalue())

    def test_version_file_wins_over_guessing(self):
        (self.proj / uft.VERSION_FILE).write_text("v0.2.0\n")
        commit(self.proj, "pin")
        self.run_update()
        self.assertIn("already up to date", self.out.getvalue())

    def test_second_run_is_a_noop(self):
        self.run_update()
        commit(self.proj, "update")
        self.run_update()
        self.assertIn("already up to date", self.out.getvalue())


class BetweenReleasesTests(unittest.TestCase):
    """#46: a project made from template `main` between two releases (bl-elevate was made from
    the commit right after v0.2.0)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        tmp = Path(self.tmp.name)
        self.tmpl, self.proj = tmp / "template", tmp / "project"
        self.tmpl.mkdir()
        self.proj.mkdir()
        init_repo(self.tmpl)
        write_tree(self.tmpl, V1)
        commit(self.tmpl, "v1")
        sh("git", "tag", "v0.1.0", cwd=self.tmpl)
        write_tree(self.tmpl, {"scripts/untouched.sh": "echo mid\n"})
        commit(self.tmpl, "mid-release fix")
        self.mid = sh("git", "rev-parse", "--short=10", "HEAD", cwd=self.tmpl).strip()
        for path in set(V1) - set(V2):
            (self.tmpl / path).unlink()
        write_tree(self.tmpl, V2)
        commit(self.tmpl, "v2")
        sh("git", "tag", "v0.2.0", cwd=self.tmpl)
        init_repo(self.proj)
        write_tree(self.proj, V1)
        write_tree(self.proj, {"scripts/untouched.sh": "echo mid\n", "README.md": "# acme\n"})
        commit(self.proj, "project from main")
        cwd = Path.cwd()
        os.chdir(self.proj)
        self.addCleanup(os.chdir, cwd)

    def run_update(self, *args: str) -> int:
        self.out = io.StringIO()
        with contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.out):
            return uft.main(["--source", str(self.tmpl), "--no-checks", *args])

    def test_guess_finds_the_commit_and_no_false_conflict(self):
        self.assertEqual(self.run_update(), 0, self.out.getvalue())
        out = self.out.getvalue()
        self.assertIn(f"template commit {self.mid} (after v0.1.0)", out)
        self.assertNotIn("CONFLICT", out)
        self.assertEqual((self.proj / "scripts" / "untouched.sh").read_text(), "echo v2\n")
        self.assertIn("bump bd", out)  # v0.2.0's steps
        self.assertNotIn("- first", out)  # v0.1.0's steps were already taken

    def test_base_accepts_a_commit(self):
        # This crashed in v0.3.0: upgrading_notes parsed the base as vX.Y.Z.
        self.assertEqual(self.run_update("--base", self.mid, "--dry-run"), 0, self.out.getvalue())
        self.assertIn(f"{self.mid} → v0.2.0", self.out.getvalue())

    def test_version_file_from_main_still_finds_the_commit(self):
        # #52: the template ships .template-version, and on main between releases it still names
        # the last release. Trusting it alone made the mid-release fix a false conflict.
        (self.proj / uft.VERSION_FILE).write_text("v0.1.0\n")
        commit(self.proj, "template-version as main shipped it")
        self.assertEqual(self.run_update(), 0, self.out.getvalue())
        out = self.out.getvalue()
        self.assertIn(f"template commit {self.mid}", out)
        self.assertNotIn("CONFLICT", out)
        self.assertEqual((self.proj / "scripts" / "untouched.sh").read_text(), "echo v2\n")

    def test_version_file_kept_when_the_files_are_the_release(self):
        # A project still holding the release's copy of a file the later commit changed was made
        # from the release, not from that commit.
        (self.proj / uft.VERSION_FILE).write_text("v0.1.0\n")
        (self.proj / "scripts" / "untouched.sh").write_text("echo v1\n")
        commit(self.proj, "made from the release")
        self.assertEqual(self.run_update("--dry-run"), 0, self.out.getvalue())
        self.assertIn("(base .template-version)", self.out.getvalue())

    def test_project_newer_than_the_newest_release_is_left_alone(self):
        # Made from main after the newest release: updating "to" that release would go backwards.
        write_tree(self.tmpl, {"scripts/untouched.sh": "echo post\n"})
        commit(self.tmpl, "after v0.2.0")
        for path in set(V1) - set(V2):
            (self.proj / path).unlink()
        write_tree(self.proj, {**V2, "README.md": "# acme\n", "scripts/untouched.sh": "echo post\n",
                               uft.VERSION_FILE: "v0.2.0\n"})
        commit(self.proj, "project from main after v0.2.0")
        self.assertEqual(self.run_update(), 0, self.out.getvalue())
        self.assertIn("already up to date", self.out.getvalue())
        self.assertEqual((self.proj / "scripts" / "untouched.sh").read_text(), "echo post\n")


class InstallTests(unittest.TestCase):
    """#60: --install adds the template to a repo that was not made from it. Done when, on a repo
    that already has a README, CLAUDE.md, .gitignore, .claude/settings.local.json and its own
    files, the install is one reviewable diff: nothing of the repo's overwritten, .template-version
    written, undo.sh restoring the repo exactly, and the next update starting from the release."""

    OWN = {
        "README.md": "# acme\n",
        "CLAUDE.md": "# acme rules\n",
        "LICENSE": "Proprietary. All rights reserved.\n",
        "AGENTS.md": "# acme agents\n\nUse the Makefile.\n",
        "SECURITY.md": "# acme security\n\nMail security@acme.invalid.\n",
        ".gitignore": "node_modules/\n.venv/\n.claude/settings.local.json\n",
        ".claude/settings.json": json.dumps({"permissions": {"allow": ["Bash(npm test:*)"]}}, indent=2) + "\n",
        "src/app.py": "print('acme')\n",
    }

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        tmp = Path(self.tmp.name)
        self.tmpl, self.proj = tmp / "template", tmp / "project"
        self.tmpl.mkdir()
        self.proj.mkdir()
        init_repo(self.tmpl)
        write_tree(self.tmpl, {**V2, "SECURITY.md": "# Security\n\nReport it to the template.\n"})
        commit(self.tmpl, "v2")
        sh("git", "tag", "v0.2.0", cwd=self.tmpl)
        init_repo(self.proj)
        write_tree(self.proj, self.OWN)
        commit(self.proj, "acme")
        (self.proj / ".claude" / "settings.local.json").write_text('{"model": "mine"}\n')  # untracked, ignored
        cwd = Path.cwd()
        os.chdir(self.proj)
        self.addCleanup(os.chdir, cwd)

    def run_install(self, *args: str) -> int:
        self.out = io.StringIO()
        with contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.out):
            return uft.main(["--source", str(self.tmpl), "--no-checks", "--install", *args])

    def read(self, path: str) -> str:
        return (self.proj / path).read_text(encoding="utf-8")

    def snapshot(self) -> dict[str, bytes]:
        return {str(p.relative_to(self.proj)): p.read_bytes() for p in self.proj.rglob("*")
                if p.is_file() and ".git" not in p.relative_to(self.proj).parts}

    def test_install(self):
        self.assertEqual(self.run_install(), 2, self.out.getvalue())  # 2: files the repo already had
        out = self.out.getvalue()
        self.assertIn("installing v0.2.0", out)
        # nothing of the repo's overwritten
        for path in ("README.md", "CLAUDE.md", "LICENSE", "AGENTS.md", "SECURITY.md", "src/app.py"):
            self.assertEqual(self.read(path), self.OWN[path], path)
        self.assertEqual(self.read(".claude/settings.local.json"), '{"model": "mine"}\n')
        # new files added; json merged by key; .gitignore as a set of lines
        self.assertEqual(self.read("scripts/bridge.py"), V2["scripts/bridge.py"])
        self.assertEqual(self.read("Taskfile.yml"), V2["Taskfile.yml"])
        settings = json.loads(self.read(".claude/settings.json"))
        self.assertEqual(sorted(settings["permissions"]["allow"]), ["Bash(bd ready:*)", "Bash(npm test:*)"])
        self.assertIn("SessionStart", settings["hooks"])
        gitignore = self.read(".gitignore").splitlines()
        self.assertEqual(gitignore[:3], ["node_modules/", ".venv/", ".claude/settings.local.json"])
        self.assertEqual(gitignore.count(".venv/"), 1)
        self.assertIn(".template-update/", gitignore)
        self.assertEqual(self.read(uft.VERSION_FILE), "v0.2.0\n")
        # collisions: left alone, saved without a base, listed for /update-template
        work = next((self.proj / uft.WORK_DIR).iterdir())
        for path in ("AGENTS.md", "SECURITY.md"):
            self.assertTrue((work / "conflicts" / f"{path}.local").is_file())
            self.assertTrue((work / "conflicts" / f"{path}.template").is_file())
            self.assertFalse((work / "conflicts" / f"{path}.base").exists())
        self.assertIn("no `.base`", (work / "CONFLICTS.md").read_text())
        # the steps left to do, with the CLAUDE.md import first; no release notes for an install
        self.assertIn("Add a line `@AGENTS.md`", out)
        self.assertIn("bootstrap.sh", (work / "REPORT.md").read_text())
        self.assertNotIn("bump bd", out)
        self.assertNotIn("LICENSE", out)

    def test_claude_md_added_when_the_repo_has_none(self):
        (self.proj / "CLAUDE.md").unlink()
        commit(self.proj, "no CLAUDE.md")
        self.run_install()
        self.assertEqual(self.read("CLAUDE.md"), V2["CLAUDE.md"])
        self.assertNotIn("Add a line `@AGENTS.md`", self.out.getvalue())

    def test_security_md_added_when_the_repo_has_none(self):
        (self.proj / "SECURITY.md").unlink()
        commit(self.proj, "no SECURITY.md")
        self.run_install()
        self.assertIn("Report it to the template", self.read("SECURITY.md"))
        self.assertIn("replace its \"Reporting a vulnerability\" section", self.out.getvalue())

    def test_undo_restores_the_repo_exactly(self):
        before, status = self.snapshot(), sh("git", "status", "--porcelain", "--untracked-files=all", cwd=self.proj)
        self.run_install()
        (self.proj / "AGENTS.md").write_text("merged by /update-template\n")  # a resolution, taken back too
        undo = next((self.proj / uft.WORK_DIR).iterdir()) / "undo.sh"
        sh("bash", str(undo), cwd=self.proj)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(sh("git", "status", "--porcelain", "--untracked-files=all", cwd=self.proj), status)
        for leftover in ("scripts", "_bmad", ".template-update", uft.VERSION_FILE):
            self.assertFalse((self.proj / leftover).exists(), leftover)

    def test_next_update_starts_from_the_recorded_release(self):
        self.run_install()
        commit(self.proj, "install the template")  # the merged .gitignore covers the run folder
        self.assertNotIn(uft.WORK_DIR, sh("git", "ls-files", cwd=self.proj))
        write_tree(self.tmpl, {"scripts/untouched.sh": "echo v3\n"})
        commit(self.tmpl, "v3")
        sh("git", "tag", "v0.3.0", cwd=self.tmpl)
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            uft.main(["--source", str(self.tmpl), "--no-checks"])
        self.assertIn("template: v0.2.0 → v0.3.0  (base .template-version)", out.getvalue())
        self.assertEqual(self.read("scripts/untouched.sh"), "echo v3\n")

    def test_dry_run_writes_nothing(self):
        before = self.snapshot()
        self.assertEqual(self.run_install("--dry-run"), 0)
        self.assertEqual(self.snapshot(), before)
        self.assertIn("CONFLICT", self.out.getvalue())

    def test_refuses_a_repo_that_has_the_template(self):
        for marker in (uft.VERSION_FILE, "scripts/bmad_beads.py"):
            with self.subTest(marker=marker):
                write_tree(self.proj, {marker: "v0.1.0\n"})
                commit(self.proj, marker)
                self.assertEqual(self.run_install(), 1)
                self.assertIn("run without --install", self.out.getvalue())
                (self.proj / marker).unlink()
                commit(self.proj, f"drop {marker}")


class MergeLineSetsTests(unittest.TestCase):
    def test_adds_only_missing_patterns_with_their_comments(self):
        local = b"node_modules/\n.venv/\n"
        new = b"# --- Python ---\n.venv/\n__pycache__/\n\n# --- OS ---\n.DS_Store\n\n# --- all present ---\nnode_modules/\n"
        self.assertEqual(uft.merge_line_sets(local, new),
                         b"node_modules/\n.venv/\n\n# --- Python ---\n__pycache__/\n\n# --- OS ---\n.DS_Store\n")

    def test_nothing_missing_leaves_the_file_as_it_is(self):
        self.assertEqual(uft.merge_line_sets(b".venv/", b"# py\n.venv/\n"), b".venv/")


class DeletedFileTests(unittest.TestCase):
    """#69: a project made from main after a release, which then deleted a file the template added
    after that release, was taken to be on the release, and nobody's edits came up as conflicts."""

    def test_a_deleted_file_does_not_hide_the_later_commit(self):
        with tempfile.TemporaryDirectory() as d:
            tmpl, proj = Path(d) / "template", Path(d) / "project"
            tmpl.mkdir()
            proj.mkdir()
            init_repo(tmpl)
            write_tree(tmpl, {"scripts/tool.sh": "echo a\n", "UPGRADING.md": "# Upgrading\n"})
            commit(tmpl, "v1")
            sh("git", "tag", "v0.1.0", cwd=tmpl)
            write_tree(tmpl, {"scripts/tool.sh": "echo b\n", ".github/dependabot.yml": "version: 2\n"})
            commit(tmpl, "after v0.1.0: tool.sh fix, dependabot")
            mid = sh("git", "rev-parse", "--short=10", "HEAD", cwd=tmpl).strip()
            write_tree(tmpl, {"scripts/tool.sh": "echo c\n"})
            commit(tmpl, "v2")
            sh("git", "tag", "v0.2.0", cwd=tmpl)
            # Made from `mid`, whose .template-version still named v0.1.0; dependabot.yml deleted.
            init_repo(proj)
            write_tree(proj, {"scripts/tool.sh": "echo b\n", "UPGRADING.md": "# Upgrading\n",
                              uft.VERSION_FILE: "v0.1.0\n", uft.IGNORE_FILE: ".github/dependabot.yml\n"})
            commit(proj, "made from main after v0.1.0, without dependabot")
            cwd = Path.cwd()
            os.chdir(proj)
            self.addCleanup(os.chdir, cwd)
            out = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                code = uft.main(["--source", str(tmpl), "--no-checks"])
            self.assertIn(f"template commit {mid}", out.getvalue())
            self.assertNotIn("CONFLICT", out.getvalue())
            self.assertEqual(code, 0, out.getvalue())
            self.assertEqual((proj / "scripts" / "tool.sh").read_text(), "echo c\n")
            self.assertFalse((proj / ".github" / "dependabot.yml").exists())


class DocsPinTests(unittest.TestCase):
    """#46: the docs must run the release's own updater (and new_project.py), not whatever is on main.
    The scripts' own help counts: once bmad-lanes' v1 is on main, a link to main 404s, and `uv run`
    of a 404 runs its body as Python (a SyntaxError)."""

    def test_script_urls_name_the_current_release(self):
        root = Path(__file__).resolve().parent.parent
        version = (root / uft.VERSION_FILE).read_text(encoding="utf-8").strip()
        for doc in ("README.md", "UPGRADING.md", ".claude/commands/update-template.md",
                    "scripts/update_from_template.py", "scripts/new_project.py"):
            refs = re.findall(r"bmad-beads-template/([^/\s]+)/scripts/(?:update_from_template|new_project)\.py",
                              (root / doc).read_text(encoding="utf-8"))
            with self.subTest(doc):
                self.assertTrue(set(refs) <= {version, "<tag>"}, f"{doc} runs a script from {refs}, not {version}")


class JsonMergeTests(unittest.TestCase):
    def test_list_union_with_removals(self):
        v = uft.merge_json_value(["a", "b"], ["a", "b", "mine"], ["a", "c"])
        self.assertEqual(v, ["a", "mine", "c"])

    def test_scalar_conflict(self):
        self.assertIs(uft.merge_json_value({"k": 1}, {"k": 2}, {"k": 3}), uft.CONFLICT)

    def test_local_key_deletion_respected(self):
        self.assertEqual(uft.merge_json_value({"a": 1, "b": 1}, {"a": 1}, {"a": 1, "b": 1, "c": 1}), {"a": 1, "c": 1})


if __name__ == "__main__":
    unittest.main(verbosity=1)
