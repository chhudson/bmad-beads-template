# Release checklist for v1.0

The steps that happen once, at the v1.0 release, and the ones every release repeats. Each is the
owner's to do; agents prepare and report.

## Before v1.0.0

1. On the `v0` branch, release v0.5.2, which stops v0's updater from moving to 1.0 by itself
   and points to the upgrade guide (ADR 0001, "Consequences").
2. Test the rename on a throwaway repository first: create one, rename it, and check that git
   clone, fetch and push, and `raw.githubusercontent.com` links, still reach it under the old
   name (ADR 0001's open question). GitHub keeps redirecting the old name only while no new
   repository takes it.

## The rename (ADR 0001, "Name")

3. Rename the GitHub repository from `bmad-beads-template` to `bmad-lanes`.
4. Update the links in this repository that name the old repository: `README.md` and
   `SECURITY.md` (`grep -rn bmad-beads-template` lists them). The ADRs keep theirs: they record
   what was true when written, and GitHub redirects them.
5. Rename the local checkout folder to `bmad-lanes` and point its `origin` at the new URL.
   Claude Code keeps this project's memory under `~/.claude/projects/`, in a folder named after
   the checkout's path, so move that folder too, or a session in the renamed checkout starts
   with no memory of the project.
6. Turn off the repository's "Template repository" setting, which also ends v0's
   `new_project.py`.

## Every release

7. Bump the actions pinned in `assets/github/workflows/lanes-gate.yml`. Dependabot watches only
   `.github/workflows/`, so it does not see this file. For each action, compare the pinned SHA
   with the newest tag (`git ls-remote https://github.com/<owner>/<action> 'refs/tags/v*'`),
   and keep the version comment beside the SHA.
8. Run `npm test` and `npm run typecheck`.
9. Set the version in `package.json`, `plugin/.claude-plugin/plugin.json` and the plugin's entry
   in `.claude-plugin/marketplace.json`; a test fails when they differ. For the first release,
   also remove `"private": true`.
10. Land `v1` on `main` through one pull request (first release), tag `v<version>`, and run
    `npm publish`. `claude plugin tag plugin` adds the plugin's own tag, `lanes--v<version>`,
    after checking that the manifest and the marketplace entry agree.
11. On a real project, run `npx bmad-lanes@<version> install`, then `protect` once the workflow
    is on main. GitHub's docs did not say whether a personal account can use rulesets on a
    private repository; if `protect` is refused there, record GitHub's message here.
