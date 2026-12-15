---
description: Show every claim in this bmad-lanes project, which lane holds which ticket and what is waiting to land. Use to see what other lanes are doing.
---

Run `.lanes/lanes status` at the top of this worktree. It prints one JSON object whose `claims`
list every claim on the shared remote.

Group them by `state`:

- `held`: a lane is working the ticket; give its `expires`.
- `landing`: the pull request waits for the owner to merge it.
- `expired`: the holder stopped renewing; the next lane to claim the ticket takes it over.
- `landed`: the ticket's work is on main.

For each, give the ticket, the lane and the branch. Say which claim, if any, is this worktree's:
its lane id ends with this worktree's folder name. If it exits non-zero, report its `message`.
