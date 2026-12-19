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
commit status anyone with push access posts under that name. A check you add with
`--require-check` is bound to the Actions app too when a job of a workflow on main that runs on
`pull_request` reports it, and one from another CI accepts any source. A rerun keeps every check
the ruleset requires and every binding it has, such as one you made in GitHub's settings: it adds
the checks you name, changes only the gate's binding, and drops nothing. To drop a check, remove it
from the ruleset in GitHub's settings. A binding stops a commit status, not the pull request's own
workflows: a `pull_request` workflow runs the branch's copy, which can report a check under any
name (below).

## What `bmad-lanes start` runs

Before any git runs, `start` reads, as files and as git reads them, the pointers git would
follow: it refuses a main checkout whose git folder holds a `commondir`, and any lane whose `.git`
file or `commondir` disagrees with the main checkout's record of it, since git would follow either
to a config of the lane's choosing. It runs only outside the lanes' worktrees, where a lane's agent
could have made a repository whose config git would obey, and finds the main checkout from the
`.git` folder above where it runs, so no git runs in a folder it has not checked. The plugin's hooks and `lanes` do not check
these pointers yet. Then, in the main checkout, it runs git (a fetch, and `worktree add` for a new
lane); `claude auth
status` and `gh auth status --active` under your `CLAUDE_CONFIG_DIR` and `GH_CONFIG_DIR`, to show the
accounts; `npm config get cache` and `uv cache dir`; and `lanes` at the version origin/main pins.
npx starts from `~/.cache/bmad-lanes/npx`, as for the plugin's hooks, and only `lanes` changes into
the lane, so an `.npmrc` a lane left in its worktree cannot pick npm's registry. To open the session
it runs `herdr-app`, `tmux`, `osascript` or `claude --bg`, with your environment less the variables
a Claude session sets for itself (`CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_EFFORT` and `CLAUDE_CODE_*`, a
messaging token among them). The session's command sets `LANES_PORT`, `CLAUDE_CONFIG_DIR` and
`GH_CONFIG_DIR` through `env` and nothing else of yours, and never carries a token.

## What bounds a lane

A session `start` opens gets the lane policy through `claude --settings`, which ranks above every
settings file but managed settings, so a project's own settings cannot loosen it:

- Claude Code's Bash sandbox runs every command and every program it starts, `node -e` included.
  Nothing is retried outside it, and the session does not start when the sandbox cannot.
- Commands write only in the lane's worktree, the temporary folder, the lane's own npm and uv
  caches (never yours, which hold installs and environments that run outside the sandbox), and the
  main checkout's git folder, where a linked worktree's commits go. They connect only to
  github.com, api.github.com, raw.githubusercontent.com, registry.npmjs.org, pypi.org and
  files.pythonhosted.org, and to hosts in your own Claude user settings. A project's
  `allowedDomains`, `allowWrite` and `excludedCommands` are ignored.
- Neither a command nor Claude's own file tools may write what programs outside the sandbox act on:
  the main checkout's git `config`, `config.worktree`, `HEAD`, `index`, `hooks/`, `info/` and
  `modules/`; what points git at a git folder or its objects (`commondir`, `gitdir` and
  `objects/info/alternates` in the main git folder, the lane's `.git` file, and each worktree's
  `commondir`, `gitdir` and `config.worktree`); remotes defined the old way (`remotes/`,
  `branches/`); the main checkout's operations in progress (`rebase-merge/`, `rebase-apply/`,
  `sequencer/`); bmad-lanes' snapshot cache, `.git/lanes/`, whose `tickets.py` `lanes` runs; and the
  lane's `.claude/` and `.mcp.json`, whose hooks and servers Claude Code runs outside the sandbox.
  With the cache closed, `lanes` in a lane makes its snapshots in the temporary folder. On Linux,
  where `denyWrite` reads no wildcard, other worktrees' pointer files are named for the lanes that
  existed when the lane started; a lane made later relies on Claude Code's own protection of those
  files, measured on macOS only, and on `start` checking every lane's pointers when it runs.
- The session cannot switch to `bypassPermissions`. Asked for at the start, it runs in your default
  mode instead.
- On macOS, with Claude Code 2.1.351, a sandboxed command could not read other processes'
  arguments or environment: `ps` and `pgrep` fail, and `sysctl(KERN_PROCARGS2)` read 3 of 997
  processes, 2 of them its own parents. No document promises this, so each field test measures it
  again. On Linux the sandbox's PID namespace hides other processes.
- gh's network commands fail inside the macOS sandbox (it cannot verify TLS there). The policy
  leaves gh in the sandbox anyway: excluding it would run it with your full access, and a lane
  needs it only for the token `land` reads, which works.

What the policy does not bound:

- Claude's file tools, hooks, MCP servers and plugins run outside the sandbox. Permission rules
  govern the file tools. In `auto` mode a classifier model reviews each action, and by default it
  lets Claude push to any branch of the repository and open a pull request.
- Sandboxed commands can read most of your files, your other projects included.
  `permissions.blockReadsOutsideWorkingDirectories` would stop that, but a lane then needs read
  access to npm's and uv's caches, uv's Python installations, gh's configuration and the
  Keychain's folder, so the policy leaves it out for now.
- Services on localhost. A lane's tests may start a server, so commands may listen and connect on
  localhost, and can reach any local service that asks for no authentication.
- The main checkout's object store and refs. A lane can move any branch of the clone, another
  lane's included. It can also replace the content of any object the clone already has, since git
  hands back what an object file holds without checking it against its id. Anything checked out
  of the clone later outside the sandbox, by you in the main checkout or by another lane's claim,
  can then carry the lane's content. `lanes` checks every object of the snapshots it runs, and
  refuses a changed one; nothing else does. `git fsck` in the main checkout finds such a change,
  and is worth running before you check out or run anything after a lane you do not trust. An
  object store per lane is left to a later ADR.
- GitHub. A lane uses your GitHub credentials to claim and to land, and with them can do what your
  account can, such as merge a pull request. The rule that agents never merge is what stops that.
  Only a separate GitHub identity for agents would bound it; ADR 0001 defers one, to be revisited
  before `--loop` runs unattended overnight or a second person joins a project.
- What you run yourself in a lane's worktree, such as its tests or its `.lanes/lanes`: that is the
  lane's code, to be read before it runs, as in any review.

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
instruction. `/lanes:start` runs only when you type it,
since each lane draws on your Claude usage and works under your GitHub account. The skills
pre-approve no command, so your permission settings decide what Claude may run from them; to let Claude run the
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
