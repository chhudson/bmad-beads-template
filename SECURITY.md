# Security

## Reporting a vulnerability

Report it privately through GitHub's private vulnerability reporting:
[Security → Report a vulnerability](https://github.com/chhudson/bmad-lanes/security/advisories/new).
Please don't open a public issue for it.

This covers this repository's own code: the `lanes` command, the installer, the Claude Code plugin
and the workflows they ship. Problems in BMAD Method itself belong to
[BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD).

v0.x (BMAD 6 and beads) is maintained on the `v0` branch. Its `SECURITY.md` lists what the
template runs without asking.

## What bmad-lanes writes and runs in a project

`npx bmad-lanes lane <name>` adds a git worktree under `.lanes/worktrees/` and changes nothing
else, apart from putting that hook in place if it is missing.

`npx bmad-lanes install` and `update` write six things into the repository and nothing else:
the ticket-gate workflow (`.github/workflows/lanes-gate.yml`), the `lanes` command
(`.lanes/lanes`), and one marked section each of `AGENTS.md`, `_bmad/custom/rules.toml`,
`.gitattributes` and `.gitignore`, recording what they wrote in `.lanes/installed.json`.
Outside the repository they write two files in the clone's git folder, which git does not
version: the pre-push guard (`bmad-lanes/pre-push`), and a pre-push hook that runs it before every
push from any of the clone's worktrees. Neither ever runs a file from the checkout, so no branch
can change what runs on push. An existing pre-push hook, or hooks kept elsewhere with
`core.hooksPath`, are left alone. The guard refuses pushes to main and to `refs/claims/`; it
catches mistakes, and `git push --no-verify` skips it. The `rules.toml` section is instructions to BMAD's
build skills: run `.lanes/lanes claim`, `heartbeat` and `land` at set points. Review it like
code, since an agent follows it. The `.gitattributes` line uses git's built-in `union` merge
driver for `deferred-work.md`, which runs no script. They never
commit, push or overwrite a file edited by hand without `--force`, and never write through a
symlink: an owned path, or a folder above it, that is a symlink stops the run, `--force` or not. `.lanes/lanes` runs
`npx --package=bmad-lanes@<version>` with the exact version that installed it, so the code it
fetches changes only when `update` changes that line. `bmad-lanes protect` creates or updates one
ruleset on GitHub, named `bmad-lanes: main`, and changes no other setting. In it the `ticket gate`
check is bound to the GitHub Actions app, so only the gate's own workflow job satisfies it, not a
commit status anyone with push access posts under that name. Checks you add with
`--require-check` accept any source, since your CI may not be Actions.

## What the Claude Code plugin runs

The `lanes` plugin (`plugin/`) has two hooks. At session start, and at most once every 10 minutes
after a tool call, in the background, each asks `lanes heartbeat` to renew the claim of the lane
the session is in, which pushes to the shared remote when the renewal is due. They act only in a checkout that has `.lanes/installed.json`, and they
never run a file from the checkout: a plugin hook runs in every session, in any repository, so a
repository's own `.lanes/lanes` would decide what runs. They read the pinned bmad-lanes version
from `.lanes/installed.json`, as data, and run that release through `npx` from a folder of your
own, `~/.cache/bmad-lanes/npx` (mode 0700, with a `package.json` so npm looks for no project
above it). Neither the checkout nor a shared `/tmp` can then plant an `.npmrc` that picks npm's
registry. What they tell Claude names only the claim fields this checkout confirms: the branch if it
is the one checked out, the initiative if this checkout's plan has it, and the ticket as a
numeric BMAD ref. It never quotes the lane id or repeats a message. Claims come from the shared
remote, which anyone with push access writes, and a well-formed name can still read as an
instruction. The skills pre-approve no
command, so your permission settings decide what Claude may run from them; to let Claude run the
project's `.lanes/lanes` without asking in a project you trust, allow `Bash(.lanes/lanes *)` in
that project's settings.

## The GitHub token

`lanes land`, `lanes ready` and `status` (for the pull request list), and `bmad-lanes protect` call GitHub's API, and send a token only where it belongs:

- To github.com: `GH_TOKEN`, else `GITHUB_TOKEN`, as with `gh`.
- To any other host (GitHub Enterprise Server): `GH_ENTERPRISE_TOKEN` or
  `GITHUB_ENTERPRISE_TOKEN`, and only when `GH_HOST` names that host. This is stricter than
  `gh`, so a repository's `origin` alone cannot draw a token to a host you did not name.
- Without one of those, `gh auth token --hostname <host>`: the token `gh` stored for that host,
  in the system keychain.
- To an API set with `GITHUB_API_URL` or `GITHUB_GRAPHQL_URL`, as GitHub Actions sets them: only
  a token given in the environment with it, never one from `gh`, and only if both URLs name the
  same host.

`LANES_HOST=none` makes `lanes` call no API at all.

## What claims and the ticket gate guarantee

Claims coordinate lanes that cooperate. They do not authenticate anyone. A claim is a ref under
`refs/claims/` that anyone with push access to the repository can write, delete or forge, naming
any lane. The lease on each update stops two honest lanes from taking one ticket at once; it does
not stop a writer from lying. Tier 1 rests on that (ADR 0001): everyone who can push is trusted,
and the owner's review and merge is the control. Needing claimants without write access is one
of ADR 0001's triggers for tier 2.

The ticket gate runs BMAD's code (`_bmad/`) only from the pull request's base, never from the
branch, and fails when it cannot read the branch's plan. In CI the checkout is the branch's, so
the shipped workflow installs bmad-lanes outside it (an `.npmrc` there cannot choose npm's
registry), and the gate runs uv with `--no-config` (a `uv.toml` or `pyproject.toml` there cannot
choose its package index). A pull request can still change the
workflow that runs the gate, because a `pull_request` workflow runs the branch's copy of it. The
gate's claim check reads the claim's state and branch, not who made the commits: a commit anyone
with push access adds to the branch, GitHub's "Update branch" included, passes under the lane's
claim. The gate catches mistakes and stale lanes. It does not stop the author of a pull request.
