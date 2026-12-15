---
description: Give up this lane's claim on its ticket, so that another lane can take it over.
disable-model-invocation: true
---

Run `.lanes/lanes release` at the top of this worktree, and report the ticket it released.

The lane's commits stay where they are: in this worktree, and on the ticket's branch on origin
if it was pushed. A lane that claims the ticket next starts from the pushed branch, so push work
worth keeping first. Exit 3 with `no-claim` or `lost` means this lane held nothing to release.
