# bmad-lanes

Coordination for a few people and coding agents building from one
[BMAD Method 7](https://github.com/bmad-code-org/BMAD-METHOD) plan at the same time. Each lane is
a git worktree. A lane claims a ticket with a compare-and-swap ref on the shared remote, reads
readiness from BMAD's own `tickets.py` on `origin/main`, and lands through a pull request.

A Claude Code plugin, `lanes`, adds `/lanes:` skills and keeps a lane's claim renewed while
Claude works: `/plugin marketplace add chhudson/bmad-lanes`, then
`/plugin install lanes@bmad-lanes` at user scope. A lane is its own checkout, so a project-scope
install, which lives in the main checkout's `.claude/settings.json`, reaches a lane only once that
file is committed and on the lane's branch. The plugin's hooks do nothing outside a bmad-lanes
project.

**Status: released** as the npm package `bmad-lanes`; 1.0.0 came out on 2026-12-15. In a BMAD 7
project's checkout, `npx bmad-lanes install` writes the files it owns, and `npx bmad-lanes --help`
lists the other commands. The design is [ADR 0001](docs/adr/0001-bmad-lanes-v1-architecture.md); the
plan and its progress are in [issue #87](https://github.com/chhudson/bmad-lanes/issues/87).

## Setting up a project

bmad-lanes needs git, Node 22.18 or later, uv, and a BMAD 7 project that is installed
(`npx bmad-method install`) and set up (say "bmad setup" in your coding agent), with `main` on the
shared remote already.

1. On a branch, run `npx bmad-lanes install`, commit what it lists, and land it through a pull
   request. The pre-push guard it puts in the clone refuses pushes to `main`, so push `main` before
   installing, not after.
2. Once the gate's workflow is on `main`, `npx bmad-lanes@<version> protect` makes the gate a
   required check; `install`'s last note gives the command with the version filled in. GitHub
   allows that on a public repository, or on a private one with GitHub Pro, Team or Enterprise
   Cloud. A private repository on GitHub Free cannot be protected: the gate still reports on every
   pull request, but a failing gate does not block a merge.
3. `npx bmad-lanes lane <name>` makes a lane, a worktree in `.lanes/worktrees/<name>`. The Lanes
   section that `install` adds to `AGENTS.md` says how a lane claims, builds and lands a ticket.
4. A new release reaches a project only through `npx bmad-lanes@<version> update`, run on a branch
   and landed like the install: `.lanes/lanes`, the gate's workflow and the plugin's hooks all run
   the version the project pins.

Looking for the BMAD 6 and beads template? It is v0.x, on the
[`v0` branch](https://github.com/chhudson/bmad-lanes/tree/v0), and its releases are
unchanged. [UPGRADING.md](UPGRADING.md) takes a v0.5 project to v1.

## Licence

MIT, see [LICENSE](LICENSE). Vendored material under `docs/references/` keeps its own licence.
