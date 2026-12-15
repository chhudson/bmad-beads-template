# Project instructions for Claude Code

@AGENTS.md

`AGENTS.md`, imported above, is the protocol for working in this repository. The import is
what loads it: Claude Code reads `AGENTS.md` on its own only when there is no `CLAUDE.md`.

## Project facts

- Stack: TypeScript in strict mode, one npm package, Node 22.18 or later, which runs `.ts`
  directly (ADR 0001). TypeScript 7 typechecks; nothing is compiled yet, and Node will not
  strip types under `node_modules`, so the package needs a build step before it is published.
- Run / test: `npm test` (the acceptance suite, see `test/README.md`; the first run installs
  BMAD 7.2.1 into `node_modules/.cache` and needs the network), `npm run typecheck`. Run the
  command by hand with `node src/cli.ts <verb>` inside a BMAD 7 project's git checkout.
- Layout: `src/cli.ts` (arguments, JSON, exit codes), `src/verbs.ts` (the verbs), `src/claims.ts`
  (claim refs on the remote), `src/bmad.ts` (`tickets.py` and snapshots of a commit),
  `src/lane.ts` (lane id, port, branch name), `src/host.ts` (host adapters: `github`, the default,
  and `none`), `src/github.ts` (GitHub's REST and GraphQL APIs over fetch). `assets/` holds the
  files the installer writes into projects, such as the ticket-gate workflow.
- Contract: `src/contract.ts` is the specification of `lanes <verb>`. Change it only together
  with the suite.
- Conventions: `docs/references/README.md` is the manifest of vendored standards and library
  docs. Decisions are ADRs in `docs/adr/`.
