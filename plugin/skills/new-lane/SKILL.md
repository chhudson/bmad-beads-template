---
description: Make a new lane, a git worktree of this clone, to build a ticket in parallel with other lanes. Takes the lane's name, which must be unique on this machine.
argument-hint: <name>
---

1. Read `version` from `.lanes/installed.json` at the top of this checkout, so the lane is made
   by the bmad-lanes release this project uses.
2. Run `npx --yes bmad-lanes@<version> lane $ARGUMENTS`. It makes the worktree in
   `.lanes/worktrees/<name>` of the main checkout, detached at a fresh origin/main.
3. Report its `path`, its lane id and any notes. Then tell the user to start a new Claude Code
   session in that folder (`cd <path>` and run `claude` there): this session stays in its own.

If it exits non-zero, report its message: a name in use, or bmad-lanes not yet on origin/main.
