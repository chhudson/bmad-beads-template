# bmad-lanes

Coordination for a few people and coding agents building from one
[BMAD Method 7](https://github.com/bmad-code-org/BMAD-METHOD) plan at the same time. Each lane is
a git worktree. A lane claims a ticket with a compare-and-swap ref on the shared remote, reads
readiness from BMAD's own `tickets.py` on `origin/main`, and lands through a pull request.

A Claude Code plugin, `lanes`, adds `/lanes:` skills and keeps a lane's claim renewed while
Claude works: `/plugin marketplace add chhudson/bmad-lanes`, then
`/plugin install lanes@bmad-lanes` at user scope. A lane is its own checkout, so a project-scope
install, which lives in the main checkout's `.claude/settings.json`, reaches a lane only once that
file is committed and on the lane's branch. The plugin's hooks do nothing outside a bmad-lanes
project.

**Status: released** as the npm package `bmad-lanes`; 1.0.0 came out on 2026-12-15. In a BMAD 7
project's checkout, `npx bmad-lanes install` writes the files it owns, and `npx bmad-lanes --help`
lists the other commands. The [releases](https://github.com/chhudson/bmad-lanes/releases) say what
changed in each version. The design is [ADR 0001](docs/adr/0001-bmad-lanes-v1-architecture.md), and
what is left to do is in the [issues](https://github.com/chhudson/bmad-lanes/issues).

## Setting up a project

bmad-lanes needs git, Node 22.18 or later, uv, and a BMAD 7 project that is installed
(`npx bmad-method install`) and set up (say "bmad setup" in your coding agent), with `main` on the
shared remote already.

1. On a branch, run `npx bmad-lanes install`, commit what it lists, and land it through a pull
   request. The pre-push guard it puts in the clone refuses pushes to `main`, so push `main` before
   installing, not after.
2. Have CI run the project's tests. The gate checks the ticket, not the code, and bmad-lanes
   writes no test workflow: the command, runtime and services are the project's to choose, and
   `install` warns while no workflow but the gate runs on pull requests. Add one that runs the tests
   on `pull_request`, which is what `protect` can require before a merge, and on `push` to main,
   which catches anything that reaches main another way. Hold it to the bar this repository's own
   CI meets: triggers `pull_request` and `push` only, never `pull_request_target`;
   `permissions: { contents: read }`; actions pinned to a commit SHA, with the version in a comment;
   no `${{ }}` inside `run:`; `persist-credentials: false` on the checkout; a job name that stays
   put, since it is the check's name. It can be a ticket in the plan: a lane builds it test-first,
   and you review it like any other work.
3. Once the gate's workflow is on `main`, `npx bmad-lanes@<version> protect --require-check <check>`
   makes the gate and your tests' check required; `install`'s last note gives the command with the
   version filled in, and `protect` warns when it would require the gate alone. GitHub allows that
   on a public repository, or on a private one with GitHub Pro, Team or Enterprise Cloud. A private
   repository on GitHub Free cannot be protected: the gate still reports on every pull request, but
   a failing gate does not block a merge. A rerun keeps every check main already requires and adds
   the ones you name; to drop one, remove it from the ruleset `bmad-lanes: main` in GitHub's
   settings.
4. `npx bmad-lanes lane <name>` makes a lane, a worktree in `.lanes/worktrees/<name>`, and
   `start` (below) makes one and starts it on a ticket. The Lanes section that `install` adds to
   `AGENTS.md` says how a lane claims, builds and lands a ticket.
5. A new release reaches a project only through `npx bmad-lanes@<version> update`, run on a branch
   and landed like the install: `.lanes/lanes`, the gate's workflow and the plugin's hooks all run
   the version the project pins.

Looking for the BMAD 6 and beads template? It is v0.x, on the
[`v0` branch](https://github.com/chhudson/bmad-lanes/tree/v0), and its releases are
unchanged. [UPGRADING.md](UPGRADING.md) takes a v0.5 project to v1.

## Starting a lane

`npx bmad-lanes@<version> start <lane> <ticket>`, run in the main checkout, starts a lane in one
step; `/lanes:start` does the same from Claude Code, and runs only when you type it. It reads the
bmad-lanes version origin/main pins, prints the Claude and GitHub accounts the lane will run as,
makes the lane's worktree if it is missing, claims the ticket in your shell, and opens Claude Code
in the lane on `/bmad-build-auto ticket <ticket>`. A refused claim stops it there, with nothing
opened. `--human` claims as a person and runs `/bmad-build`; `start <lane> --loop` runs the dev
agent's unattended loop, which claims each ticket itself; `--dry-run` prints what it would do.

`--terminal`, else the environment variable `LANES_TERMINAL`, says where the session opens:
`herdr` (a Herdr tab), `tmux` (a window in the current tmux session, or in a detached session
`lanes`), `iterm` (an iTerm2 tab), `terminal` (a Terminal window), `bg` (`claude --bg`, which
`claude attach` opens), or `none`, the default, which prints the command for you to run, and,
when nothing chose `none`, how to have `start` open the session. The first time `iterm` or
`terminal` runs, macOS asks whether the app your shell runs in, such as Herdr Core, may control
iTerm or Terminal, and `start` waits for your answer. While that app's switch for it is off in
System Settings › Privacy & Security › Automation, `start` stops at once and says so. The
session gets the lane's port in `LANES_PORT` and runs under the lane policy, Claude Code's sandbox
with the settings [SECURITY.md](SECURITY.md#what-bounds-a-lane) lists.
There a command that needs a host other than GitHub, npm or PyPI fails: add the host to
`sandbox.network.allowedDomains` in your own Claude user settings, since a project's
`.claude/settings.json` cannot widen the policy.

A lane has one port. A tool that also opens a second, fixed port still clashes when two lanes run it
at once, so move that port or turn it off in a lane. The Cloudflare Vite plugin is one: it opens a
debugging inspector on port 9229 by default, under `vite preview` as well as `vite dev`, and
end-to-end tests in two lanes at once failed on it with `EADDRINUSE 127.0.0.1:9229`. Its
`inspectorPort` option moves the inspector or disables it.

`start` needs the project on bmad-lanes 1.1.0 or later. It runs on macOS and Linux, and on Windows
inside WSL2. Each lane draws on your Claude plan's usage, and lanes on one account share its usage
windows.

## Several accounts

A lane runs as the Claude account and the GitHub account of the shell that ran `start`.
`CLAUDE_CONFIG_DIR` picks Claude Code's configuration folder and `GH_CONFIG_DIR` gh's, so each
account gets folders of its own: sign each Claude folder in once, with the browser already signed
in to that account, and install the `lanes` plugin in each. A `use-<account>` command in your shell
that exports both variables for the current terminal then makes a `start` typed after it run its
lane under that account. For an organization whose repositories belong to another GitHub account,
git can follow the repository instead of the terminal: a `url.insteadOf` rewrite with a credential
helper for that account, and an `includeIf "hasconfig:remote.*.url:..."` for its commit email.
`/lanes:accounts` walks through the setup and shows each change before it makes it, and
`start --dry-run` prints the accounts a lane would use.

## Licence

MIT, see [LICENSE](LICENSE). Vendored material under `docs/references/` keeps its own licence.
