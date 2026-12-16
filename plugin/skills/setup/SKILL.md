---
description: Set this BMAD 7 project up for bmad-lanes, or update it. Writes the ticket-gate workflow, the lanes command, and sections of AGENTS.md, BMAD's rules.toml, .gitattributes and .gitignore.
argument-hint: "[update]"
disable-model-invocation: true
---

1. Check this is a git checkout with BMAD 7 set up: `_bmad/method/scripts/tickets.py` exists.
   If not, stop and say BMAD comes first (`npx bmad-method install`, then its setup).
2. Pick the command: `update` when `.lanes/installed.json` exists, else `install`. Run
   `npx --yes bmad-lanes@latest <command> --dry-run` and show the user every planned change and
   note. Ask before writing anything.
3. Run it again without `--dry-run`. If it refuses (exit 3), show which files and why. Use
   `--force` only when the user says so, after telling them it replaces edits made by hand.
4. Tell the user what comes next. Commit the files on a branch and land it through a pull
   request: the pre-push guard refuses pushes straight to main. Once the workflow is on main,
   `npx bmad-lanes@<version> protect` makes the ticket gate a required check on GitHub; add
   `--require-check <name>` for the project's own test check. Run `protect` only when the user
   asks, since it changes the repository's settings.
5. If the run warned that nothing in CI runs the project's tests, say so plainly: the gate checks
   the ticket, not the code. Offer to plan a ticket for a test workflow, held to the bar in the
   bmad-lanes README ("Setting up a project"), rather than writing one now.
