# Project instructions for Claude Code

@AGENTS.md

`AGENTS.md`, imported above, is the protocol for working in this repository. The import is
what loads it: Claude Code reads `AGENTS.md` on its own only when there is no `CLAUDE.md`.

## Project facts

- Stack: TypeScript in strict mode, one npm package, Node 22 or later (ADR 0001).
- Run / test: no code yet. The acceptance suite comes next.
- Conventions: `docs/references/README.md` is the manifest of vendored standards and library
  docs. Decisions are ADRs in `docs/adr/`.
