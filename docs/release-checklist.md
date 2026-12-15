# Release checklist for v1.0

The steps that happen once, at the v1.0 release, and the ones every release repeats. Each is the
owner's to do; agents prepare and report.

## Before v1.0.0

1. On the `v0` branch, release v0.5.2, which points to the upgrade guide (ADR 0001,
   "Consequences"). What keeps every v0 updater, old ones included, from moving a project to
   bmad-lanes is the shape of bmad-lanes' tags (step 11), not v0.5.2: v0's updater takes the
   newest tag shaped exactly `vX.Y.Z`. Measured 2026-12-15 (spikes repository, spike 6): with v1
   tagged `v1.0.0`, v0.5.0's updater would have merged 72 files of bmad-lanes' source into a
   project; tagged `bmad-lanes--v1.0.0`, it offered the ordinary v0.5.1 update.
2. Test the rename on a throwaway repository first: create one, rename it, and check that git
   clone, fetch and push, and `raw.githubusercontent.com` links, still reach it under the old
   name (ADR 0001's open question). GitHub keeps redirecting the old name only while no new
   repository takes it.
3. Claim the npm name early. Done 2026-12-15: the owner published a placeholder, `0.0.1` (no
   code, MIT, a README pointing here), through npm's staged publishing, which also left npm's own
   `0.0.0-stage` placeholder; npm's docs say to keep that one. Until then the name was free
   (npm returned 404), and every project's `.lanes/lanes` and ticket gate fetch from it. In the
   package's settings on npmjs.com, choose "Require two-factor authentication and disallow bypass
   2fa tokens".

## The rename (ADR 0001, "Name")

4. Rename the GitHub repository from `bmad-beads-template` to `bmad-lanes`.
5. Update the links in this repository that name the old repository: `README.md` and
   `SECURITY.md` (`grep -rn bmad-beads-template` lists them). The ADRs keep theirs: they record
   what was true when written, and GitHub redirects them.
6. Rename the local checkout folder to `bmad-lanes` and point its `origin` at the new URL.
   Claude Code keeps this project's memory under `~/.claude/projects/`, in a folder named after
   the checkout's path, so move that folder too, or a session in the renamed checkout starts
   with no memory of the project.
7. Turn off the repository's "Template repository" setting, which also ends v0's
   `new_project.py`.

## Every release

8. Bump the actions pinned in `assets/github/workflows/lanes-gate.yml`. Dependabot watches only
   `.github/workflows/`, so it does not see this file. For each action, compare the pinned SHA
   with the newest tag (`git ls-remote https://github.com/<owner>/<action> 'refs/tags/v*'`),
   and keep the version comment beside the SHA.
9. Run `npm test` and `npm run typecheck`.
10. Set the version in `package.json`, `plugin/.claude-plugin/plugin.json` and the plugin's entry
    in `.claude-plugin/marketplace.json`; a test fails when they differ. For the first release,
    also remove `"private": true`.
11. Land `v1` on `main` through one pull request (first release), tag `bmad-lanes--v<version>`,
    and run `npm publish`. Never tag `v<version>` in this repository: v0's updater would take it
    for a template release (step 1). `npm version` makes exactly that tag, so set the version by
    hand (step 10) or run it with `--no-git-tag-version`. `claude plugin tag plugin` adds the
    plugin's own tag, `lanes--v<version>`, after checking that the manifest and the marketplace
    entry agree. First release: `npm deprecate bmad-lanes@0.0.1 "placeholder; use 1.0.0 or later"`,
    then check that `npm view bmad-lanes dist-tags` shows `latest` at the new version.
12. On a real project, run `npx bmad-lanes@<version> install`, then `protect` once the workflow
    is on main. GitHub's docs did not say whether a personal account can use rulesets on a
    private repository; if `protect` is refused there, record GitHub's message here.
