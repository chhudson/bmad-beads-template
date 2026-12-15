# bmad-lanes

Coordination for a few people and coding agents building from one
[BMAD Method 7](https://github.com/bmad-code-org/BMAD-METHOD) plan at the same time. Each lane is
a git worktree. A lane claims a ticket with a compare-and-swap ref on the shared remote, reads
readiness from BMAD's own `tickets.py` on `origin/main`, and lands through a pull request.

A Claude Code plugin, `lanes`, adds `/lanes:` skills and keeps a lane's claim renewed while
Claude works: `/plugin marketplace add chhudson/bmad-lanes`, then
`/plugin install lanes@bmad-lanes`.

**Status: released** as the npm package `bmad-lanes`; 1.0.0 came out on 2026-12-15. In a BMAD 7
project's checkout, `npx bmad-lanes install` writes the files it owns, and `npx bmad-lanes --help`
lists the other commands. The design is [ADR 0001](docs/adr/0001-bmad-lanes-v1-architecture.md); the
plan and its progress are in [issue #87](https://github.com/chhudson/bmad-lanes/issues/87).

Looking for the BMAD 6 and beads template? It is v0.x, on the
[`v0` branch](https://github.com/chhudson/bmad-lanes/tree/v0), and its releases are
unchanged. [UPGRADING.md](UPGRADING.md) takes a v0.5 project to v1.

## Licence

MIT, see [LICENSE](LICENSE). Vendored material under `docs/references/` keeps its own licence.
