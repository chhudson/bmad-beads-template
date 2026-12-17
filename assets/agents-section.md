## Lanes

This project builds from one BMAD 7 plan in parallel lanes: each lane is a git worktree working
one ticket at a time. `.lanes/lanes` coordinates them. Every call prints one JSON object; exit 0
means done, 3 means refused (read `reason`), 4 means the shared remote could not be reached.

### Working a ticket

Each lane is its own worktree. `npx bmad-lanes lane <name>` makes one in
`.lanes/worktrees/<name>`, at a fresh origin/main; work there, never in another lane's. The name
becomes the end of the lane's id, so it must be unique on this machine.

A person starts a lane with `npx bmad-lanes start <lane> <ticket>` in the main checkout. It makes
the worktree if need be, claims the ticket in the shell, and opens Claude Code in the lane on
`bmad-build-auto` (`bmad-build` with `--human`) under a sandbox policy; `--loop` opens the dev
agent's unattended loop instead. Agents do not start lanes: each lane draws on the person's Claude
usage and works under their GitHub account, so starting one is the person's decision.

1. `.lanes/lanes ready` lists the tickets ready to start on origin/main that no lane holds.
   Never read readiness with `tickets.py next` in your own worktree: it counts work that has not
   landed yet. Work kept outside the plan, in BMAD's `backlog/` (discovered work, deferred
   findings), is listed only by `.lanes/lanes ready --initiative backlog`; claim one of those with
   `--initiative backlog` as well.
2. `.lanes/lanes claim <ticket>` claims one, such as `1.2`, and switches the worktree to the
   ticket's branch, `<epic>/<id>-<slug>`. Build only a ticket you hold. If the claim is refused,
   pick another ticket: `held` means another lane has it, `not-ready` means its prerequisites
   have not landed, and `needs-human` means a person must do part of it.
3. Build it with `bmad-build-auto` on `ticket <ticket>`, or `bmad-build` with a person.
4. Renew the claim with `.lanes/lanes heartbeat` at least every 10 minutes while you work. An
   agent's claim lapses after 30 minutes without one, and another lane may then take the ticket.
   `heartbeat` pushes a renewal only once a third of the lease has passed, and says in `renewed`
   whether it did, so a call it did not need costs no push.
5. Once the story is `built` and committed, `.lanes/lanes land` pushes the branch and puts its
   pull request up for review. If main has moved on since the branch was cut, `land` refuses with
   `behind` and pushes nothing: merge main in (`git fetch origin main`, then
   `git merge origin/main`), rerun the tests and land again. Its message says when origin's copy
   of the branch has commits you lack; take those first with
   `git pull --no-rebase origin <branch>`.
6. To give a ticket up, `.lanes/lanes release`.

BMAD's build skills do steps 2, 4 and 5 themselves: bmad-lanes adds rules for them to
`_bmad/custom/rules.toml`. `bmad-build-auto` claims its ticket, renews the claim at least every
10 minutes and lands it at `built`; `bmad-build` claims as a person and offers to land; the dev agent's
unattended loop takes its tickets from `.lanes/lanes ready`.

`.lanes/lanes status` shows every claim, and `.lanes/lanes events` the history of all of them.
With the `lanes` plugin for Claude Code, a session also renews its lane's claim on its own, and
starts by saying which ticket the lane holds.

### Rules

- Agents open pull requests but never approve, merge or arm auto-merge one. The owner merges.
- Test first: write each test before the code it checks, run it, and watch it fail for the reason
  you expect; then write the code that makes it pass. Never weaken, skip or delete a test to make it
  pass. Record each red run in the story's plan.
- A server you start for a ticket listens on the lane's port, `LANES_PORT` when it is set, else
  `lane.port` in the output of `.lanes/lanes heartbeat`, so that lanes running side by side never
  collide.
- In a lane `bmad-lanes start` opened, commands run in a sandbox: they write only in the worktree,
  the temporary folder and the lane's own npm and uv caches, and reach only GitHub, npm, PyPI and the hosts in
  the person's own Claude user settings. A command that needs more fails rather than asking; report
  it, and the person adds the host to `sandbox.network.allowedDomains` in their user settings (a
  project's `.claude/settings.json` cannot). gh's network commands fail inside a lane on macOS,
  where gh cannot verify TLS in the sandbox; a lane needs none of them, since claims and pushes go
  through git and `.lanes/lanes land` reads gh's token without gh's network.
- Check, don't assume. When a change relies on a fact about code or a service it did not write
  (an API, a flag, a default, a limit, how a version behaves), check it in this session before
  relying on it: the project's vendored docs if it keeps them, then the library's or vendor's own
  docs (through a docs server if this session has one), then web search with the search tools this
  session provides. Prefer the vendor's own pages, confirm a figure that matters in two independent
  sources, and never paste code from a search result. Record each such fact in the story's plan
  with where you checked it, and say what you could not check.
- A ticket with `hitl` set needs a person; only a claim made with `--human` can take it.
- `plan_checkpoint`: a person approves the plan before the build. `done_checkpoint`: after the
  ticket, stop until a person says to continue. `lanes ready` shows both on every ticket.
- Never push to `refs/claims/` yourself, and never share one worktree between two lanes. The
  pre-push guard bmad-lanes puts in each clone refuses pushes to main and to `refs/claims/`;
  never get past it with `--no-verify`.
- The `ticket gate` check fails a pull request whose prerequisites have not landed, whose story
  is not built, whose lane no longer holds the claim, or whose branch is behind main. Merge main
  into the branch, and land again, to fix the last. The owner may press GitHub's "Update branch"
  instead; the branch on origin is then ahead of the lane, so before landing again run
  `git pull --no-rebase origin <branch>` in the lane.
