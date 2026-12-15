# Project instructions for Claude Code

@AGENTS.md

`AGENTS.md`, imported above, is the protocol for working in this repository. The import is
what loads it: Claude Code reads `AGENTS.md` on its own only when there is no `CLAUDE.md`.

## Project facts

- Stack: TypeScript in strict mode, one npm package, Node 22.18 or later, which runs `.ts`
  directly (ADR 0001). TypeScript 7 typechecks. Node will not strip types under `node_modules`,
  so the package ships compiled: `npm run build` writes `dist/` (`tsconfig.build.json`), and
  `npm pack` builds first. Two binaries: `lanes` (the contract) and `bmad-lanes` (the installer).
- Run / test: `npm test` (the acceptance suite, see `test/README.md`; the first run installs
  BMAD 7.2.1 into `node_modules/.cache` and needs the network), `npm run typecheck`. CI runs both
  (`.github/workflows/test.yml`); main's branch protection requires its job, `test`. Run the
  command by hand with `node src/cli.ts <verb>` inside a BMAD 7 project's git checkout.
- Layout: `src/cli.ts` (arguments, JSON, exit codes), `src/verbs.ts` (the verbs), `src/claims.ts`
  (claim refs on the remote), `src/bmad.ts` (`tickets.py` and snapshots of a commit),
  `src/lane.ts` (lane id, port, branch name), `src/host.ts` (host adapters: `github`, the default,
  and `none`), `src/github.ts` (GitHub's REST and GraphQL APIs over fetch), `src/bmad-lanes.ts`
  with `src/install.ts`, `src/protect.ts`, `src/worktree.ts` and `src/remove-v0.ts` (the
  installer, `protect`, `lane`, which makes a lane worktree, and `remove-v0`, which takes
  bmad-beads-template v0 out of a project). `assets/` holds what the installer
  writes into projects: the ticket-gate workflow, `.lanes/lanes`, and the sections for AGENTS.md,
  BMAD's `_bmad/custom/rules.toml` and `.gitattributes`; and `v0-files.json`, every version v0
  shipped of the files `remove-v0` removes only when unedited. A rule may set only keys the target
  skill's `customize.toml` exposes; `test/bmad-rules.test.ts` runs BMAD's own `--check` on them.
- Plugin: `plugin/` is the Claude Code plugin `lanes` (skills, and hooks in TypeScript that Node
  runs directly), listed by the marketplace in `.claude-plugin/marketplace.json`. Its version
  stays equal to the package's. `claude plugin validate --strict plugin` checks it. Hooks never
  run a file from the checkout; skills pre-approve no command.
- Contract: `src/contract.ts` is the specification of `lanes <verb>`. Change it only together
  with the suite.
- Conventions: `docs/references/README.md` is the manifest of vendored standards and library
  docs. Decisions are ADRs in `docs/adr/`.
