---
description: List the BMAD tickets ready to start in this bmad-lanes project, and which lanes hold the rest. Use when choosing what to build next.
---

Run `.lanes/lanes ready` at the top of this worktree. Add `--initiative <folder>` only when the
user names an initiative, or `--initiative backlog` when they ask about the backlog: work kept
outside the plan, such as discovered work and deferred findings, which the plain command does not
list. It prints one JSON object.

Report it briefly:

- `ready`: the tickets to start, each as its ref, title and epic. Say when one has `hitl` set (a
  person must claim it, with `--human`) or a `plan_checkpoint` or `done_checkpoint` (a person
  approves the plan first, or says when to continue after it).
- `claimed`: tickets BMAD counts as ready that a lane holds already, with the holder's lane and
  the claim's state.
- `blocked`: tickets whose prerequisites have not landed on main, each with `waiting_on`, the
  tickets (or whole epics, by folder) it waits on. An empty `waiting_on` means BMAD blocks it for
  another reason, such as a recorded blocker.

If it exits non-zero, report its `message`. Claim nothing unless the user asks.
