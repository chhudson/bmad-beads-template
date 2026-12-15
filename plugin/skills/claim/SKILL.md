---
description: Claim a BMAD ticket for this lane before building it, so that no other lane or person starts it. Takes the ticket's ref, such as 1.2.
argument-hint: <ticket> [--human]
---

Claim ticket $ARGUMENTS for this lane: run `.lanes/lanes claim $ARGUMENTS` at the top of this
worktree. Add `--human` only when the user says a person will do part of the work.

- Exit 0: this lane holds the ticket, and the worktree is now on its branch, `claim.branch`.
  Report the ticket, the branch and `lane.port`, the port this lane's servers should use. Build
  it only if the user asked: `bmad-build-auto` on `ticket <ref>`, or `bmad-build` with a person.
- Exit 3: refused, and `reason` says why. `held`: another lane has it (`holder.lane`).
  `not-ready`: its prerequisites have not landed. `needs-human`: a person must claim it, with
  `--human`. Suggest `/lanes:ready` for another ticket.
- Exit 4: the shared remote cannot be reached, and nothing was claimed.
- Exit 1: report `message`. Uncommitted changes, for one, stop a claim: commit or stash them.
