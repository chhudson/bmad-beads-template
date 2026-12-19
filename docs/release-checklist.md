# Release checklist for v1.0

The steps that happen once, at the v1.0 release, and the ones every release repeats. Each is the
owner's to do; agents prepare and report.

## Before v1.0.0

1. Test the rename on a throwaway repository first. Done 2026-12-15, which answers ADR 0001's
   open question: git, raw links and the API all still reach a repository under its old name.
   The owner made a public repository, tagged it and renamed it (`chhudson/rename-probe-old` to
   `rename-probe-new`). Under the old name, anonymous git clone (with and without `.git`) and
   fetch in a clone made before the rename worked, and so did the owner's push, which printed
   "This repository moved" and updated the branch. `raw.githubusercontent.com` links at a tag
   and at a branch answered 200, with no redirect, even for a file never requested before (the
   CDN reported a cache miss); a branch link served a commit pushed after the rename, and
   `uv run` of a tag link ran the script. The REST API answered 301 to `/repositories/<id>`,
   which `gh api` follows, and `gh repo view` (GraphQL) resolved the old name. The web page
   answered 200 briefly after the rename, then 301. The checks passed again six minutes later,
   past the raw cache's 300 seconds, and failed every one against a repository that never
   existed. GitHub keeps redirecting the old name only while no new repository takes it; that
   was not tested.
2. Claim the npm name early. Done 2026-12-15: the owner published a placeholder, `0.0.1` (no
   code, MIT, a README pointing here), through npm's staged publishing, which also left npm's own
   `0.0.0-stage` placeholder; npm's docs say to keep that one. Until then the name was free
   (npm returned 404), and every project's `.lanes/lanes` and ticket gate fetch from it. In the
   package's settings on npmjs.com, choose "Require two-factor authentication and disallow bypass
   2fa tokens". Set 2026-12-15, before 1.0.0 was published.

## The rename (ADR 0001, "Name")

3. Rename the GitHub repository from `bmad-beads-template` to `bmad-lanes`. Done 2026-12-15
   with `gh repo rename`. Right after, the old name still answered anonymous git, a v0.5.1 raw
   link (200) and the REST API, and its web page redirected (301).
4. Update the links in this repository that name the old repository (`grep -rn
   bmad-beads-template` lists them). Done 2026-12-15: `README.md`, `SECURITY.md`,
   `plugin/README.md` and the plugin manifest's `homepage` and `repository`. The ADRs keep
   theirs: they record what was true when written, and GitHub redirects them. So do
   `assets/v0-files.json`'s `source` and the places that name bmad-beads-template v0 as the
   product being replaced.
5. Rename the local checkout folder to `bmad-lanes` and point its `origin` at the new URL.
   Claude Code keeps this project's memory under `~/.claude/projects/`, in a folder named after
   the checkout's path, so move that folder too, or a session in the renamed checkout starts
   with no memory of the project. Done 2026-12-15: the checkout is
   `~/Desktop/projects/bmad-lanes`, `origin` is `https://github.com/chhudson/bmad-lanes.git` and
   fetches without a "moved" notice, and the first session in the new folder loaded the
   project's memory. A Claude Code session still open in the old folder during the move goes on
   writing its transcript under the old key, so end sessions before moving.
6. Turn off the repository's "Template repository" setting. Done 2026-12-15 with `gh repo edit
   chhudson/bmad-lanes --template=false`; GraphQL and REST both report it off. That ends "Use
   this template" and v0's `new_project.py` on GitHub (`gh repo create --template`). It does
   not end the local path: `new_project.py --local` and v0's README clone the default branch
   with `git clone --depth 1`, so once step 10 puts v1 on main they copy bmad-lanes' source
   and then stop at the missing `scripts/bootstrap.sh`. v0.5.2 (step 11) closes that path:
   its `new_project.py` stops with a pointer to bmad-lanes when given this repository under
   either name, and its README drops the by-hand clone. Earlier releases' copies still clone.

## Every release

7. Bump the actions pinned in `assets/github/workflows/lanes-gate.yml`. Dependabot watches only
   `.github/workflows/`, so it does not see this file. For each action, compare the pinned SHA
   with the newest tag (`git ls-remote https://github.com/<owner>/<action> 'refs/tags/v*'`),
   and keep the version comment beside the SHA.
8. Run `npm test` and `npm run typecheck`.
9. Set the version in `package.json`, `plugin/.claude-plugin/plugin.json` and the plugin's entry
   in `.claude-plugin/marketplace.json`; a test fails when they differ. For the first release,
   also remove `"private": true`.
10. Land the release on `main` through a pull request, tag `bmad-lanes--v<version>`, and run `npm
    publish`. First release: `v1` lands as a fast-forward, so each of its commits keeps its SHA (ADR
    0002 cites four). Main's branch protection requires linear history and the check `test`, which
    `.github/workflows/test.yml` reports; GitHub's rebase merge gives every commit a new SHA and a
    squash makes one commit, and neither keeps the cited ones. So push `v1`, open its pull request
    into `main`, and once `test` has passed on its head, push that commit: `git push origin
    v1:main`. GitHub's docs call this an indirect merge and mark the pull request merged; a commit
    whose required checks passed may be pushed to a protected branch. The release's tags go on that
    commit. Never tag `v<version>` in this repository: v0's updater moves a project to the newest
    tag shaped exactly `vX.Y.Z`, and would take it for a template release (ADR 0004). Measured
    2026-12-15 (spikes repository, spike 6): with v1 tagged `v1.0.0`, a v0.5.0 project's updater
    would have merged 72 files of bmad-lanes' source into it; tagged `bmad-lanes--v1.0.0`, it
    offered the ordinary v0.5.1 update. Measured again 2026-12-15 with v1 on main, which spike 6 did
    not record: in a bare copy of this repository with main fast-forwarded to v1 and HEAD on main,
    projects made from v0.5.0 and v0.5.1, and one with no `.template-version`, ran their own
    updaters. Each was offered v0.5.1, or nothing new, and once `v0.5.2` was tagged on
    `release/v0.5.2`, v0.5.2; the v0.5.1 project's six files were exactly the release's, and no
    project saw a file of v1's. `npm version` makes a `v<version>` tag, so set the version by hand
    (step 9) or run it with `--no-git-tag-version`. Before `npm publish`, check that `npm whoami`
    names you: with a lapsed sign-in, npm answers the upload with 404 Not Found rather than asking
    you to sign in (seen at 1.0.3), and `npm login` renews it. `claude plugin tag plugin` adds the
    plugin's own tag, `lanes--v<version>`, after checking that the manifest and the marketplace
    entry agree. Once npm serves the version, publish its GitHub release on the tag, marked Latest:
    `gh release create bmad-lanes--v<version> --verify-tag --title "bmad-lanes <version>"
    --notes-file <notes> --latest`. Without `--verify-tag`, a tag missing from GitHub is made from
    the default branch's newest commit, which need not be the release commit.
    First release: `npm deprecate bmad-lanes@0.0.1 "placeholder; use 1.0.0 or later"`, then check
    that `npm view bmad-lanes dist-tags` shows `latest` at the new version.

    Done for 1.0.0 on 2026-12-15. Pull request #88; `test` passed on its head, fd79d52, from the
    GitHub Actions app main requires. Pushing that commit by its full SHA (`git push origin
    <sha>:main`) fast-forwarded main from 99f73b5 with no notice of a bypassed rule, and GitHub
    marked #88 merged with fd79d52 as its merge commit; the repository's auto-delete setting then
    removed the `v1` branch on GitHub. CI's push run on main passed. `bmad-lanes--v1.0.0` and
    `lanes--v1.0.0` are annotated tags on fd79d52. npm holds 1.0.0 with `gitHead` fd79d52 and the 45
    files of `npm pack --dry-run`; installed from the registry the way the gate installs it,
    `bmad-lanes --version` printed 1.0.0 and `lanes capabilities` listed contract 1's nine verbs.
    0.0.1 is deprecated and `latest` is 1.0.0 (read from registry.npmjs.org directly). The README
    packed into 1.0.0 still called the project unreleased; the next release carries the corrected
    one.

    Done for 1.0.1 on 2026-12-15, which changed only that README. Pull requests #89 (the README and
    AGENTS.md after 1.0.0) and #90 (`release/1.0.1`, on top of #89); once `test` had passed on
    35c305e, pushing that commit fast-forwarded main from fd79d52, and GitHub marked both pull
    requests merged with their own heads as merge commits. CI's push run on main passed.
    `bmad-lanes--v1.0.1` and `lanes--v1.0.1` are annotated tags on 35c305e. npm holds 1.0.1,
    published at 22:21 UTC, with `gitHead` 35c305e and 45 files, and `latest` is 1.0.1.

    Done for 1.0.2 on 2026-12-16, carrying ADR 0005. Pull request #93 (`release/1.0.2`, whose six
    commits include the contract changes of `contract-1.0.2`); once `test` had passed on f8632ea,
    pushing that commit fast-forwarded main from 7d77ed0 at 03:21 UTC and GitHub marked #93 merged.
    CI's push run on main passed. `bmad-lanes--v1.0.2` and `lanes--v1.0.2` are annotated tags on
    f8632ea. `npm publish` asked for the browser sign-in, then answered 202, "Your package is being
    processed and may take a few minutes to become available"; 1.0.2 appeared about four minutes
    later, published at 03:26 UTC, with `gitHead` f8632ea and 45 files, as `latest`. Installed the
    way the gate installs it, `bmad-lanes --version` printed 1.0.2 and `lanes capabilities` listed
    contract 1's nine verbs.

    Done for 1.0.3 on 2026-12-16, carrying ADR 0006. Pull request #94 (`release/1.0.3`, eight
    commits); once `test` had passed on ceab611, pushing it fast-forwarded main from f8632ea at
    15:32 UTC and GitHub marked #94 merged. CI's push run on main passed. `bmad-lanes--v1.0.3` and
    `lanes--v1.0.3` are annotated tags on ceab611. The first `npm publish` failed with `404 Not
    Found - PUT https://registry.npmjs.org/bmad-lanes` and no sign-in prompt; `npm whoami` answered
    401, so the CLI's sign-in had lapsed. After `npm login` the publish went through: 1.0.3 was
    published at 15:38 UTC, with `gitHead` ceab611 and 47 files (new: `dist/workflows.js` and its
    `.d.ts`), as `latest`. Installed the way the gate installs it, `bmad-lanes --version` printed
    1.0.3 and `lanes capabilities` listed contract 1's nine verbs.

    Done for 1.1.0 on 2026-12-17, carrying ADR 0007 and the fixes found after it. No release
    branch: main had said 1.1.0 since #97 (c663252), so the release commit is the squash merge of
    #98, 498c1e2, merged at 15:00 UTC. Step 7 changed nothing: the gate's actions were already at
    their newest tags (`actions/checkout` v7.0.1, `actions/setup-node` v7.2.0, `astral-sh/setup-uv`
    v10.4.2). On 498c1e2 the suite ran 147 tests, 145 passing, none failing, 2 todo; the typecheck
    passed, and so did CI's push run on main (run 50082543545). `bmad-lanes--v1.1.0` and
    `lanes--v1.1.0` are annotated tags on 498c1e2, the second made by `claude plugin tag plugin -m
    "lanes %s"`. 1.1.0 was published at 15:13:22 UTC, with `gitHead` 498c1e2 and 55 files (new:
    `dist/start.js`, `dist/terminals.js`, `dist/lane-policy.js` and `dist/objects.js`, each with its
    `.d.ts`), as `latest`; the registry served it from about a minute later. Installed the way the
    gate installs it, `bmad-lanes --version` printed 1.1.0, `lanes capabilities` listed contract
    1's nine verbs, and `bmad-lanes --help` listed `start`. 1.1.0 is also the first GitHub release
    of 1.x, "bmad-lanes 1.1.0" on `bmad-lanes--v1.1.0`, marked Latest at 15:15 UTC in place of
    v0.5.2. A release cannot reach a v0 project: v0's updater reads only local git tags shaped
    `vX.Y.Z` (`scripts/update_from_template.py` on `v0`).

    Done for 1.1.1 on 2026-12-17, the same day, carrying one fix from lanes-todo's field test:
    with no terminal chosen, `start` now says how to have one opened. Pull request #100 held the
    fix and the version; its squash merge, ce88d10, at 21:20 UTC, is the release commit. Step 7
    changed nothing. On ce88d10 the suite ran 148 tests, 146 passing, none failing, 2 todo; the
    typecheck passed, and so did CI's push run on main (run 50160372621). `bmad-lanes--v1.1.1` and
    `lanes--v1.1.1` are annotated tags on ce88d10. 1.1.1 was published at 23:38:20 UTC, with
    `gitHead` ce88d10 and 55 files, as `latest`; the registry served it within half a minute.
    Installed the way the gate installs it, `bmad-lanes --version` printed 1.1.1 and `lanes
    capabilities` listed contract 1's nine verbs. Its GitHub release, "bmad-lanes 1.1.1", has been
    marked Latest since 23:41 UTC.

    Done for 1.1.2 on 2026-12-18, carrying one fix from slide3-os's upgrade rehearsal: the gate
    reads only `program-`, `initiative-` and `epic-` folders as ticket containers, as BMAD's
    `tickets.py` does. Before, after a BMAD 6 to 7 migration, the gate failed every pull request on
    the migration's own record in `_bmad-output/migration-v6-v7/`. Pull request #101 held the fix
    and the version; its squash merge, 337255e, at 12:06 UTC, is the release commit. Step 7 changed
    nothing. The suite ran on #101's head, 17a0cbf, which has 337255e's tree: 150 tests, 148
    passing, none failing, 2 todo. The typecheck passed, and so did CI's push run on main (run
    50291827386). `bmad-lanes--v1.1.2` and `lanes--v1.1.2` are annotated tags on 337255e. 1.1.2 was
    published at 12:51:12 UTC, with `gitHead` 337255e and 55 files, as `latest`. Installed the way
    the gate installs it, `bmad-lanes --version` printed 1.1.2 and `lanes capabilities` listed
    contract 1's nine verbs. Its GitHub release, "bmad-lanes 1.1.2", has been marked Latest since
    12:53 UTC. In a scratch copy of slide3-os's migrated plan, `lanes gate` failed a branch with
    no ticket under 1.1.1 and passed it under 1.1.2.

    Done for 1.2.0 on 2026-12-18, the same day, carrying `remove-v0`'s changes from the same
    rehearsal: it lists the stories that open beads hold back (`heldStories`, the new field that
    makes this a minor release), a dry run says what it cannot list, the archive takes the local
    date, and an unedited v0 `SECURITY.md` is named whole. Pull request #104 held the change, the
    version and the guide's steps 3 and 6; its squash merge, f461c3b, at 14:13 UTC, is the release
    commit. Step 7 changed nothing. Before #104 was rebased onto #102 and #103, which changed only
    docs, the suite ran 156 tests, 154 passing, none failing, 2 todo; the typecheck passed, and so
    did CI's run on #104's head, 04f0b9d, which has f461c3b's tree. CI's push run on main (run
    50312880202) failed its first attempt on a test 1.2.0 did not touch, "claims: two renewals from
    the same lane at once both succeed": two heartbeats in one worktree fetched into the same local
    claim ref, and the loser's lock failure was reported as "cannot reach origin". It passed on the
    rerun, and the tags waited for that. The race is older than 1.2.0 and is the next fix.
    `bmad-lanes--v1.2.0` and `lanes--v1.2.0` are annotated tags on f461c3b. 1.2.0 was published at
    14:25:15 UTC, with `gitHead` f461c3b and 55 files, as `latest`; npm first answered that it was
    still processing it. Installed the way the gate installs it, `bmad-lanes --version` printed
    1.2.0 and `lanes capabilities` listed contract 1's nine verbs. Its GitHub release, "bmad-lanes
    1.2.0", has been marked Latest since 14:25 UTC.

    Done for 1.2.1 on 2026-12-18, the same day, carrying the fix for the race 1.2.0's push run
    found: `lanes` reads origin with `--refmap=`, so it no longer moves the clone's shared
    `refs/remotes/origin/main`, and fetches again when another call in the same worktree moved its
    refs first. Pull request #106 held the fix and the version; its squash merge, ebd1c10, at 14:54
    UTC, is the release commit. Step 7 changed nothing. On #106's head, 0e6ea47, the suite ran 159
    tests, 157 passing, none failing, 2 todo, and the typecheck passed; ebd1c10 adds only #105's
    record of 1.2.0. CI's push run on main (run 50320349804) passed on its first attempt.
    `bmad-lanes--v1.2.1` and `lanes--v1.2.1` are annotated tags on ebd1c10. 1.2.1 was published at
    15:05:16 UTC, with `gitHead` ebd1c10 and 55 files, as `latest`. Installed the way the gate
    installs it, `bmad-lanes --version` printed 1.2.1 and `lanes capabilities` listed contract 1's
    nine verbs. Its GitHub release, "bmad-lanes 1.2.1", has been marked Latest since 15:21 UTC.

    Done for 1.2.2 on 2026-12-19 (UTC), carrying four fixes from the v1.x backlog (#108 to #111) and
    a README note (#116): `protect` keeps the checks main requires, the gate says merge, the
    `bmad-build` rule stops when heartbeat fails, and `land` and `claim` read origin's copy of the
    branch as `sync` does. Pull request #118 held them and the version, and merged at 02:44 UTC as
    ad63b8c. Its security review ran after the merge and found nothing of high or medium severity,
    but a regression: with a git that translates its messages, a ticket's first claim failed as
    `unreachable`. #119 fixed that before any tag; its squash merge, f810b79, at 03:14 UTC, is the
    release commit. Step 7 changed nothing. On #119's head, 227909b, the suite ran 166 tests, 164
    passing, none failing, 2 todo, and the typecheck passed; f810b79 has the same files. CI's push
    run on main (run 50436385567) passed on its first attempt. `bmad-lanes--v1.2.2` and
    `lanes--v1.2.2` are annotated tags on f810b79. npm's sign-in had lapsed, and `npm whoami`
    showed it (401) before the publish. 1.2.2 was published at 04:15:03 UTC, with `gitHead` f810b79
    and 55 files, as `latest`. Installed the way the gate installs it, `bmad-lanes --version`
    printed 1.2.2 and `lanes capabilities` listed contract 1's nine verbs. Its GitHub release,
    "bmad-lanes 1.2.2", has been marked Latest since 04:15 UTC.

## After the first release

11. Release v0.5.2 on the `v0` branch (ADR 0004). Its release commit is prepared on the local branch
    `release/v0.5.2`. Before tagging, open the guide link in its `UPGRADING.md` section and check
    that it reaches this repository's `UPGRADING.md` at `bmad-lanes--v1.0.0`. Checked 2026-12-15,
    once the tag was pushed: 200 on github.com and raw, at its `## v1.0.0` section. Push the branch,
    open its pull request into `v0`, and merge it once the bridge tests pass; tag the merge `v0.5.2`
    (v0 keeps its `vX.Y.Z` tags) and create its GitHub release.

    Done 2026-12-15. Pull request #91, one commit from `release/v0.5.2` into `v0`, passed `test`
    and was squash-merged as 7ccd9f5. `v0.5.2` is an annotated tag on 7ccd9f5, and its GitHub
    release, "v0.5.2: bmad-lanes replaces this template", was published at 22:37 UTC; GitHub lists
    it as the repository's latest release, since v1's releases are tags and npm versions only.
12. On a real project, run `npx bmad-lanes@<version> install`, then `protect` once the workflow
    is on main. Done 2026-12-15 with 1.0.1 on chhudson/lanes-todo, a new private repository:
    BMAD 7.2.1, planned as one standalone epic of four stories (1 and 2 in parallel, 3 after 1,
    4 after 2 and 3). The install landed through PR #1, whose gate passed with no ticket. On
    GitHub Free, `protect` was refused: `GitHub GET /repos/chhudson/lanes-todo/rulesets: 403
    Upgrade to GitHub Pro or make this repository public to enable this feature.` Classic branch
    protection returns the same 403. After the account moved to GitHub Pro, `protect` created
    the ruleset. Two lanes, each a Claude Code session with the `lanes` plugin, built tickets 1
    and 2 at the same time. Lane b's `bmad-build` claimed as a person and landed PR #2, which
    passed all four gate checks. Lane a's `bmad-build-auto` landed PR #3 after #2 had merged,
    so the gate failed `up-to-date` until the owner updated the branch, then passed. Ticket 3
    became ready only once ticket 1 landed. Findings F1 to F10: #92 (main 7d77ed0) fixed or
    documented all but three; F4, F8 and F9 change the `lanes` contract and are ADR 0005, for
    1.0.2.
