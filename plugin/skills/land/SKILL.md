---
description: Land this lane's ticket once its story is built, by pushing the branch and putting its pull request up for review. Use when a lane's build reaches built.
---

First check that the story is ready to land: its plan's `status` is `built` (or `done`), and
`git status --porcelain` shows nothing uncommitted. If either is not so, say what is missing and
stop.

Then run `.lanes/lanes land` at the top of this worktree.

- Exit 0: report `head` and the pull request from `host.operations`. The claim is now
  `landing`: it lasts until the pull request is merged or closed.
- Exit 3 with `behind`: main has moved on since the branch was cut, and nothing was pushed.
  Report the message, and offer to do what it says: take origin's copy of the branch first if it
  asks, merge origin/main in, rerun the tests, then land again.
- Exit 3 with `no-claim` or `lost`: this lane holds no ticket, or another lane took it over. Do
  not push the branch any other way.
- Exit 1 or 4: report `message`. The claim stays as it was, and running land again is safe. If
  the message says origin's copy of the branch has commits this lane lacks, offer to do what it
  says: take them first, rerun the tests, then land again.

Never approve or merge the pull request, and never arm auto-merge. The owner merges.
