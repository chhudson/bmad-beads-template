# Project instructions for Claude Code

@AGENTS.md

`AGENTS.md`, imported above, is the protocol for working in this repository. The import is
what loads it: Claude Code reads `AGENTS.md` on its own only when there is no `CLAUDE.md`.

## Project facts

- Stack: TypeScript in strict mode, one npm package, Node 22.18 or later, which runs `.ts`
  directly (ADR 0001). TypeScript 7 typechecks; nothing is compiled yet.
- Run / test: `npm test` (the acceptance suite, see `test/README.md`; the first run installs
  BMAD 7.2.1 into `node_modules/.cache` and needs the network), `npm run typecheck`.
- Contract: `src/contract.ts` is the specification of `lanes <verb>`. Change it only together
  with the suite.
- Conventions: `docs/references/README.md` is the manifest of vendored standards and library
  docs. Decisions are ADRs in `docs/adr/`.
