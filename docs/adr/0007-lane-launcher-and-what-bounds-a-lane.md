# ADR 0007: a lane launcher, `bmad-lanes start`, and what bounds a lane

- Status: accepted (2026-12-16)
- Amends: ADR 0001, "Lanes" (a person starts a lane with one command, which claims before any
  session opens); ADR 0006, "Alternatives considered" (the lane's port as an environment variable,
  which ADR 0006 deferred to a launcher)
- Evidence: the 1.0.2 field test on chhudson/lanes-todo (2026-12-16); Claude Code 2.1.348, its
  `--help` and its documentation at code.claude.com, checked 2026-12-16; anthropics/sandbox-runtime,
  issues #160 and #811 and its Linux source at 6424f93; tmux 3.8a's manual; herdr-core 0.1.23,
  `hc --help`, and three probes run with it on the owner's Mac (macOS 27.2.1); gh 2.107.0's
  `help environment` and git 2.54's manual; the owner's own move, on 2026-12-16, to separate
  Claude and GitHub accounts per terminal. lanes-todo is private, so the facts this ADR rests on
  are repeated below.

## Context

### How a lane starts today

A person makes the lane with `bmad-lanes lane <name>`, opens a terminal in its worktree, starts
Claude Code, claims with `/lanes:claim <ticket>`, then runs `/bmad-build-auto ticket <ticket>` or
`/bmad-build ticket <ticket>`. Each step is typed by hand, in two places. A refused claim surfaces
inside the session, where the build skill's activation check turns it into a halt. Before 1.0.3 the
session-start hook also told two lanes they held tickets that had landed (F12).

ADR 0006 deferred passing the lane's port to the build as an environment variable to a launcher.

### What the field test showed about permissions

The 1.0.2 field test ran its lanes headless: `claude -p` with `--permission-mode acceptEdits` and
an allowlist of Read, Edit, Write, Glob, Grep, TodoWrite, Task, Agent, Skill, `Bash(.lanes/lanes *)`,
`Bash(git *)`, `Bash(uv run *)`, `Bash(node *)`, `Bash(npm *)`, `Bash(date)` and `Bash(date *)`.
Ticket 3's session met 35 permission denials and ticket 4's met 18, and each worked around them.
The allowlist bounded nothing: `node -e` runs any program, and ticket 4's session used it to launch
Chrome. In ticket 3's session an implementation subagent ran `pgrep -fl node`, which printed other
processes' command lines, several `CLAUDE_CODE_MESSAGING_TOKEN` values among them, into the
transcript. Ticket 4's session had `pgrep`, `ps`, `env` and `printenv` denied, which stops those
four names and no other way to the same data.

### What Claude Code offers

Checked 2026-12-16 against Claude Code 2.1.348 and the pages of code.claude.com/docs/en named in
brackets:

- `-n, --name` sets a session's display name, "shown in the prompt box, /resume picker, and
  terminal title" (`claude --help`).
- `--permission-mode` takes `acceptEdits`, `auto`, `bypassPermissions`, `manual`, `dontAsk` and
  `plan`. In `auto` a classifier model reviews actions before they run. By default it lets Claude
  push to any branch of the repository it works in, the default branch included, and open a pull
  request the task asks for [permission-modes; auto-mode-config, "Common boundaries"].
- `--settings <file-or-json>` adds settings for one session. They rank below managed settings and
  above every settings file [settings, "Settings precedence"].
- The Bash sandbox runs the commands of the Bash, PowerShell and Monitor tools, and every program
  they start, under Seatbelt on macOS and bubblewrap on Linux [sandboxing]. By default a sandboxed
  command can write only to the folder Claude Code started in and a temporary folder, reaches the
  network only through a proxy that checks each host against `sandbox.network.allowedDomains`, and
  can read most files. Credentials for npm, the GitHub CLI and git over HTTPS stay readable,
  "because everyday commands use them"; environment variables and the macOS Keychain are not
  hidden. Writes to `.git/hooks` and `.git/config` can fail even inside the working folder
  [sandbox-reference].
- Outside the sandbox run Claude's file and web tools (Read, Edit, Write, WebFetch, WebSearch),
  which follow permission rules; command hooks, local MCP servers, plugin language servers and
  monitors; commands listed in `sandbox.excludedCommands`; and commands Claude retries unsandboxed
  [sandbox-reference, "What runs outside the sandbox"].
- `sandbox.allowUnsandboxedCommands: false`, "strict sandbox mode", makes Claude Code ignore that
  retry. Given through `--settings` it also makes the sandbox admin-required, so a project's own
  settings cannot loosen it. `sandbox.failIfUnavailable: true` stops Claude Code at startup when
  the sandbox cannot start; without it, commands run unsandboxed. `permissions.disableBypassPermissionsMode:
  "disable"` refuses `bypassPermissions`, `--dangerously-skip-permissions` included
  [settings-reference].
- A subagent can start subagents of its own, three layers below the main conversation by default
  (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`) [sub-agents].
- `claude --bg` starts a background session, which `claude attach` opens and `claude agents`
  lists. A background session moves into a worktree under `.claude/worktrees/` before it edits,
  except when it is already inside a linked worktree, as a lane is [agent-view].
- A skill whose frontmatter sets `disable-model-invocation: true` runs only when a person types its
  command; Claude Code blocks Claude from calling it on its own [skills].
- With `CLAUDE_CONFIG_DIR` set, Claude Code keeps its settings, plugins, session history and
  `.claude.json` in that folder and keys its macOS Keychain entry to it, so sessions with different
  folders are signed in to different accounts at the same time. Two keyless Console sign-ins are
  the exception: Claude Code stores those outside the folder [authentication, "Log in with multiple
  accounts"; env-vars].

### Other processes' arguments on macOS

What the sources say, before S2 measured otherwise (see "Measurements"). On macOS, `ps`, `top` and
`pgrep` fail inside the Seatbelt profile Claude Code generates, but a
sandboxed program can still read the arguments and starting environment of the user's other
processes through `sysctl(KERN_PROCARGS2)`, which an interpreter such as Python reaches through
ctypes. anthropics/sandbox-runtime, the sandbox "developed for Claude Code" (its README), tracks
this as #160, "Claude can read envs/args of other processes with sandbox enabled", open since
2026-03-02. Its comments of 2026-12-01 and 2026-12-04 measure the read on macOS 26 and 27 and give a
fix, `(deny process-info*)` added to the generated profile, that Claude Code has no setting for.
#811, open since 2026-11-06, uses the same call to read a masked credential from the `claude`
process's own environment.

On Linux, sandbox-runtime always starts bubblewrap with `--unshare-pid` and a fresh `/proc`
(`src/sandbox/linux-sandbox-utils.ts` at 6424f93: "If we don't have --unshare-pid, it is possible to
escape the sandbox"), so a sandboxed command sees no process outside the sandbox.

S2 measured the macOS case on the owner's Mac on 2026-12-16 (macOS 27.2.1, Claude Code 2.1.348):
the read is blocked there in practice, though #160 is still open and Claude Code's documentation does
not say so. The numbers are under "Measurements".

### Terminals do not pass on the caller's environment

- tmux 3.8a's manual, "GLOBAL AND SESSION ENVIRONMENT": a new window's process gets the tmux
  server's global environment merged with its session's, not the environment of the shell that
  asked for the window. `new-window -e` sets a variable for one window.
- The owner works in Herdr, which runs on herdr-core. Its command-line tool, `hc` 0.1.23, starts a
  program in a new persistent terminal: `hc run` takes `--name` (1 to 32 of `a-z 0-9 - _`, unique
  among live terminals), `--cwd`, `--label`, `--bg` and `--no-parent`, and has no option for the
  environment. Measured 2026-12-16 on the owner's running Herdr server: a terminal started with
  `hc run` began in the caller's folder and read a variable set in the caller as unset; with the
  command prefixed by `env LANES_PROBE=via-env`, it read `via-env`.

### One person, several accounts

The owner works under three Claude accounts and two GitHub accounts, and on 2026-12-16 moved from
switching them for the whole machine (`claude auth logout` then `login`, `gh auth switch`,
`git config --global user.email`) to terminals that use different accounts side by side. What that
showed:

- Claude Code keeps one configuration folder per account, chosen with `CLAUDE_CONFIG_DIR`. A new
  folder starts with its own login and nothing else: the person's settings, user `CLAUDE.md`,
  skills, MCP servers, marketplaces and plugins have to be put there. The folder also holds what
  the account brings: plugins and skills synced from claude.ai (`plugins/synced`,
  `skills/synced`), its organization's settings and policy limits, and its own record of trusted
  folders, so a project's permission rules are ignored until that account trusts the project.
  Plugins went in with `claude plugin marketplace add` and `claude plugin install`, per folder:
  Claude Code clears unused versions from each folder's plugin cache, so two folders cannot safely
  share one cache.
- A sign-in authorizes the claude.ai account the browser is signed in to. `claude auth login
  --email <address> --sso` for one account, run while the browser was signed in to another,
  printed "Login successful" and stored the other account. Only `claude auth status` afterwards
  showed it.
- gh reads its accounts from `GH_CONFIG_DIR` (`gh help environment`). A folder whose `hosts.yml`
  names only the second GitHub account used the token gh already held for that account in the
  macOS Keychain, with no new sign-in (gh 2.107.0).
- Git can follow the repository instead of the terminal. A `url.<base>.insteadOf` rewrite gives an
  organization's remotes the account's user name, and git's credential configuration for
  `https://<user>@github.com` answers with that account's token. An `includeIf
  "hasconfig:remote.*.url:<pattern>"` includes a file that sets `user.email` for repositories whose
  remote matches; `/**` matches several path components (git 2.54's manual). Measured with the
  personal account active in gh: `git ls-remote` on one of the organization's repositories failed
  "Repository not found" without the rewrite, passed with it, and failed again once the rewrite
  was taken out. Every other repository, a lane's worktree included, kept the personal identity.

## Decision

### `bmad-lanes start`

```
bmad-lanes start <lane> <ticket> [--auto | --human] [--terminal <kind>] [--initiative <folder>] [--dry-run] [--json]
bmad-lanes start <lane> --loop [--terminal <kind>] [--initiative <folder>] [--dry-run] [--json]
```

`start` needs origin/main to pin bmad-lanes 1.1.0 or later, the first release whose rules and
`lanes` a lane relies on (`LANES_PORT`, subagent workers, and the snapshots described under "The
lane policy"); with an older pin it refuses and says to run `update` first. It runs npx from a
folder of the user's own, `~/.cache/bmad-lanes/npx` as the plugin's hooks do, and changes into the
worktree only for `lanes` itself, so that an `.npmrc` a lane left in its worktree cannot choose
npm's registry for a run outside the sandbox. Before any git runs, it checks the pointers git would
follow, reading them as files and as git reads them (the whole file, less trailing CR and LF): the
main checkout's git folder holds no `commondir`, and for every worktree the main checkout records,
the worktree's `.git` file names the record and the record's `commondir` leads back. Before 1.1.0
nothing kept a lane's agent from rewriting them, and git outside the sandbox would follow them to a
config of the lane's choosing; `start` refuses when any disagrees. It runs only outside the lanes'
worktrees, since a lane's agent could have made a repository of its own inside one, whose config
git would obey, and it finds the main checkout from the `.git` folder above where it runs, so it
runs no git in a folder it has not checked. The
plugin's hooks and `lanes` itself do not check these pointers yet.

`start` is a command of the installer, like `lane`, and runs in the main checkout. Its `lanes`
calls run the version origin/main pins (its `.lanes/installed.json`, after a fetch), as
`npx --yes --package=bmad-lanes@<version> -- lanes`, never the lane's own `.lanes/lanes`: a lane
left on an old ticket's branch keeps that branch's pin. In S1, lane `a` was on ticket 3's branch,
whose `.lanes/lanes` pinned 1.0.2; its `heartbeat` reported ticket 3, which had landed earlier
that day, as `landing` with exit 0, which would have refused the lane, while 1.0.3 answered `no-claim`
(measured 2026-12-16). In order, `start`:

1. finds the lane's worktree, `.lanes/worktrees/<lane>` of the main checkout, and makes it as
   `bmad-lanes lane <lane>` would when it is missing;
2. runs `lanes heartbeat` there. If the lane holds a live claim on another ticket, `held` or
   `landing`, `start` refuses (exit 3) and names that ticket. `lanes claim` does not check this,
   and a lane builds one ticket at a time. A lane whose pull request waits for review keeps its
   branch for the review's fixes, as the `bmad-build-auto` rule already assumes when it halts on
   another ticket's claim, so the next ticket goes to another lane;
3. claims in the shell: `lanes claim <ticket>`, with `--human` for `--human` and
   `--initiative` when given. If `lanes` refuses (exit 3) or cannot reach the remote (exit 4),
   `start` prints its JSON, exits with its code, and opens nothing. Claiming a ticket the lane
   already holds renews it (ADR 0005), so running `start` again after a terminal was closed reopens
   the session on the same claim;
4. builds the session's command and opens it in the chosen terminal. If the terminal cannot be
   opened, `start` prints the command to run by hand and exits 1. The claim stays held, and lapses
   like any other.

`--auto`, the default, claims as an agent and runs `/bmad-build-auto ticket <ticket>`. `--human`
claims with `--human` and runs `/bmad-build ticket <ticket>`. `--dry-run` writes no claim and opens
nothing: it prints the command with the port the lane would get, which is derived from the lane id.
`--json` prints one JSON object, as the installer's other commands do.

### The session's command

```
env [CLAUDE_CONFIG_DIR=<the caller's>] [GH_CONFIG_DIR=<the caller's>] LANES_PORT=<port> \
  claude -n "<lane> · ticket <ticket>" [--permission-mode auto] --settings '<the lane policy>' \
  "/bmad-build-auto ticket <ticket>"
```

- The variables are set on the command line through `env`, never by inheritance, because tmux and
  Herdr give a new terminal their server's environment.
- `/lanes:start` runs `start` inside a Claude session, whose environment holds `CLAUDECODE` and
  `CLAUDE_CODE_*` variables, a messaging token among them, besides `CLAUDE_PID` and
  `CLAUDE_EFFORT`, that session's process id and effort level. Two terminals would hand that
  environment on: `bg`, whose `claude` process `start` spawns itself, and `tmux` when `start`
  starts the tmux server, which copies the environment of the client that started it (tmux
  3.8a's manual, "GLOBAL AND SESSION ENVIRONMENT"; measured in S3). So `start` removes
  `CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_EFFORT` and every `CLAUDE_CODE_*` variable from the
  environment of each program it runs to open a terminal, so that the lane's session neither reads
  another session's token nor takes itself for a nested one.
- `CLAUDE_CONFIG_DIR` is passed when the environment `start` runs in has it set, so a lane runs
  under that environment's Claude account. A person with several accounts gives each its own
  configuration folder, as Claude Code's documentation describes. The environment is the Claude
  session that `/lanes:start` runs in, which a per-account alias such as
  `CLAUDE_CONFIG_DIR=<folder> claude` sets, or a terminal where the person exported the variable.
  An alias that sets it for `claude` alone does not set it for a `start` typed beside it in the
  same terminal, so that lane would run as the default account. Each folder needs the `lanes`
  plugin installed at user scope.
- Before it claims or opens anything, `start` prints the configuration folders it will pass and
  the Claude account and GitHub account they resolve to (`claude auth status` and
  `gh auth status --active` under those variables). `--dry-run` prints the same, and `--json`
  carries both accounts. When `claude auth status` reports no sign-in for that folder, `start`
  stops there (exit 1) and claims nothing, since the session could not build. A GitHub account
  that is not signed in gets a warning only: a project without a host needs none.
- `GH_CONFIG_DIR` likewise, so that `land`, which asks `gh auth token` when no token is set
  (`src/github.ts`), and git's gh credential helper act as the caller's GitHub account. Only the
  variables named here cross to the lane. `start` never puts a token on the command line or in
  the environment, where another process outside a sandbox can read it. Inside the lane,
  `gh auth token` works, since it reads the Keychain, but gh's own calls to GitHub's API fail on
  macOS (S1; see "The lane policy").
- `LANES_PORT` is the claim's `lane.port`. The port rule in `rules.toml` and in the Lanes section
  of AGENTS.md becomes: `LANES_PORT` when it is set, else `lane.port` in the output of
  `.lanes/lanes heartbeat`.
- `--auto` runs in `auto` mode. `--human` passes no permission mode, so the person's own default
  applies. For a person whose default is `auto`, as the owner's is, a `--human` lane runs in auto
  mode too, with the person watching and answering; for anyone else, the person approves what the
  classifier would.
- Both run with the lane policy.

### The terminal

`--terminal <kind>`, else the environment variable `LANES_TERMINAL`, else `none`. `start` does not
guess from the terminal it runs in.

| kind | how the session opens |
|---|---|
| `herdr` | a new tab in the space the Herdr window shows, without moving the person there: `herdr-app do tab.new --name "<lane> · ticket <ticket>" --folder <worktree> --argv '<command as a JSON array>' --focus false`. S3 measured that a terminal started with `hc run --no-parent` lives in Herdr's core with no space or tab, so the window never shows it; `hc` "does not arrange windows" (`hc --skill`), and `herdr-app` does. When `herdr-app` reaches no window, the terminal cannot be opened |
| `tmux` | a new window, `tmux new-window -c <worktree> -n "<lane> · <ticket>" <command>`, in the current tmux session, or in a detached session `lanes` when `start` runs outside tmux |
| `iterm`, `terminal` | through `osascript`, macOS only: a new tab of iTerm2's front window (a new window when none is open), or a new Terminal window, since Terminal's `do script` makes no tab (its scripting dictionary); `cd <worktree> && <command>` is typed into the new shell |
| `bg` | `claude --bg` with the same arguments, run in the worktree; `start` prints the id `claude attach` takes |
| `none` | `start` prints the folder and the command, for a person to run |

### Accounts, and `/lanes:accounts`

A lane runs as the Claude account and the GitHub account of the shell that ran `start`. bmad-lanes
does not manage accounts, but a lane is only as right as the accounts it inherits, so the plugin
gains a skill, `/lanes:accounts`, and the README a section, "Several accounts", that say how to set
them up:

- Claude: one configuration folder per account, and a shell alias per account that sets
  `CLAUDE_CONFIG_DIR`, with `GH_CONFIG_DIR` where the account has its own GitHub account. Each
  folder is signed in once, with the browser already signed in to that account, and checked with
  `claude auth status`. The person's setup is copied in: marketplaces and plugins installed with
  `claude plugin` commands, `settings.json` copied, the user `CLAUDE.md` and skills linked, MCP
  servers added. Each project is trusted once per account.
- GitHub: one gh configuration folder per GitHub account, chosen with `GH_CONFIG_DIR`, never
  `gh auth switch`. For each organization whose repositories belong to an account other than the
  default, a `url.insteadOf` rewrite to that account's user name with a credential helper for it,
  and an `includeIf "hasconfig:remote.*.url:..."` that sets the commit email.
- A command per account, `use-<account>`, that exports both `CLAUDE_CONFIG_DIR` and
  `GH_CONFIG_DIR` for the current terminal, as a `gh-<account>` command does for gh alone, so that
  `start` typed there runs its lane under that account.
- A check per account, run in one of its projects: the Claude account, gh's active account, the
  repository's commit email, whether its remote answers, the plugins enabled, and whether the user
  instructions load.

Claude may invoke this skill, because it changes nothing on its own. It shows each change to the
person's shell and git configuration and makes it only when the person agrees, backs each file up
first, prints no token, and changes nothing for the whole machine (no `gh auth switch`, no
`git config --global user.email`). Copying a personal setup into a client's account folder carries
the person's MCP servers and plugins with it, some of which send queries to third parties, so the
skill lists those before copying and the person can leave them out.

### The lane policy

Every session `start` opens gets these settings through `--settings`, where no project file can
loosen them:

```json
{
  "sandbox": {
    "enabled": true,
    "failIfUnavailable": true,
    "allowUnsandboxedCommands": false,
    "excludedCommands": [],
    "network": {
      "allowedDomains": ["github.com", "api.github.com", "raw.githubusercontent.com", "registry.npmjs.org", "pypi.org", "files.pythonhosted.org"],
      "allowLocalBinding": true
    },
    "filesystem": {
      "allowWrite": ["<the lane's own npm cache>", "<the lane's own uv cache>"],
      "denyWrite": ["<the files and folders below>"]
    }
  },
  "permissions": {
    "disableBypassPermissionsMode": "disable",
    "deny": ["Edit(/<each file below>)", "Edit(/<each folder below>/**)"]
  },
  "env": { "NODE_USE_ENV_PROXY": "1" }
}
```

The hosts are what `.lanes/lanes` itself needs: GitHub for claims and `land`, npm for the pinned
`bmad-lanes` that `.lanes/lanes` runs through `npx`, and PyPI for the PyYAML that `tickets.py`
declares and `uv` installs. `raw.githubusercontent.com` joined after S1's build: the "check, don't
assume" rule sends builds to vendors' own files, and the build was refused there 8 times while
checking GitHub Actions' files and its runner's source. It serves repositories' files, as
github.com already does. A project's own hosts, such as its test dependencies' registry, cannot
go in its `.claude/settings.json`: with `allowUnsandboxedCommands` false from `--settings`, Claude
Code ignores a repository's `allowedDomains` (S1). They go in the person's user settings,
`sandbox.network.allowedDomains` in `~/.claude/settings.json` of each Claude folder that starts
lanes, whose entries reach a lane (measured 2026-12-17) and every other session of that person's.
lanes-todo needs none.

The files and folders, with `<.git>` the main checkout's git folder, which a linked worktree's
commands can otherwise write (S1), and `<lane>` the lane's worktree:

- files: `<.git>/config`, `config.worktree`, `HEAD`, `index`, `commondir`, `gitdir` and
  `objects/info/alternates`; `commondir`, `gitdir` and `config.worktree` in every record folder
  `<.git>/worktrees/<name>`, stale ones and the lane's own included, by exact path and through
  `<.git>/worktrees/*/`; `<lane>/.git` and `<lane>/.mcp.json`;
- folders: `<.git>/hooks`, `info`, `modules`, `lanes`, `remotes`, `branches`, `rebase-merge`,
  `rebase-apply` and `sequencer`, and `<lane>/.claude`.

Programs outside the sandbox read some of what a lane could write: git in the clone, the `lanes`
that the plugin's hooks, `start` and the person run, and the next Claude Code session in the
worktree. So a lane may not change the main checkout's configuration, hooks, `HEAD` or `index`;
point git at another git folder, and so at another config, through a `.git` file, `commondir` or
`gitdir`, the main checkout's own included; define remotes the old way, or leave the main checkout
an operation in progress whose todo list runs commands; write bmad-lanes' snapshot cache, `<.git>/lanes`, whose `tickets.py` `lanes` runs; or
change its Claude Code configuration, `.claude/` and `.mcp.json`, whose hooks and servers Claude
Code runs outside the sandbox (security reviews of the build's commits, 2026-12-17).
`denyWrite` binds commands; the `Edit` deny rules bind Claude's own file tools, which run outside
the sandbox. Claude Code applies `Edit` rules to sandboxed commands as well, so they name nothing
git writes from the lane: a deny on the whole git folder stopped commits and fetches (measured).
A wildcard works in `denyWrite` on macOS only, where it covers lanes made after this one started;
on Linux the exact paths cover the lanes that existed when it started, and Claude Code's own
protection of those files the rest, which was measured on macOS only. `start` checks every lane's
pointers each time it runs.
Claude Code already refuses sandboxed commands' writes to `config`, `config.worktree`, `hooks`,
the worktree's `.git` file, its `commondir` and `gitdir`, `.claude/` and `.mcp.json`; the policy
names the ones in its reach as well, so that a change to that default does not open them. With the
cache closed, `lanes` in a lane reads a snapshot the cache already holds, which only a `lanes`
outside the sandbox can have written, or makes one of its own in the temporary folder.

S1's probes, three short sessions run under the policy in lane `a` on 2026-12-16, measured each of
the rest:

- `allowWrite` needs an npm cache and a uv cache. Without one, `.lanes/lanes heartbeat` failed with
  npm's `EPERM` writing `~/.npm`, and `uv run` of `tickets.py` failed with "Could not acquire lock"
  on `~/.cache/uv`; with them, both passed. S1 allowed the person's own caches. They are the lane's
  own now: npx keeps runnable installs in npm's cache (`_npx/*/node_modules/bmad-lanes`) and uv its
  environments in uv's (`environments-v2`), and the plugin's hooks, `start`, the person's
  npx-launched MCP servers and the person run those outside the sandbox (security review of the
  push of the build, 2026-12-17). `start` writes `~/.cache/bmad-lanes/lanes/<key>/env.sh`, which
  exports `npm_config_cache` and `UV_CACHE_DIR` to that folder's `npm` and `uv`, and passes it as
  `CLAUDE_ENV_FILE`, a script Claude Code runs before each Bash command alone [env-vars]. Settings
  `env` would not do: it reaches "every session and its subprocesses" [settings-reference], MCP
  servers and hooks among them. The policy allows writes to those two caches only, and denies the
  `env.sh` to Claude's file tools. Measured: the lane's Bash commands got its caches, `heartbeat`
  and `uv run tickets.py` filled them from empty, and writes to `~/.npm/_npx`, `~/.cache/uv` and
  the `env.sh` were refused.
- A commit, a fetch and a dry-run push in the linked worktree needed no write path: the sandbox
  already lets a worktree's commands write the main checkout's `.git`, except `.git/hooks`.
- `allowLocalBinding` lets a command listen on a port and connect to localhost. lanes-todo's tests
  start a server, and without it `node --test` failed; with it, 96 of 96 passed. The build rules
  have a server listen on the lane's port (ADR 0006), so the policy allows it. What that costs is
  under "What bounds a lane".
- `NODE_USE_ENV_PROXY=1` makes Node's `fetch`, which `land` uses, go through the proxy that the
  sandbox names in `HTTPS_PROXY`; curl and git use the proxy on their own. Node reads the variable
  since v24.5.0 and v22.21.0 (nodejs.org, `--use-env-proxy`). Without it, `fetch` to api.github.com
  failed `getaddrinfo ENOTFOUND`; with it, HTTP 200. The sandbox's `NO_PROXY` keeps localhost
  direct, so the tests still passed, and S1's build later landed its pull request through it.
- `excludedCommands` stays empty. gh fails TLS verification inside the macOS sandbox
  (`x509: OSStatus -26276`), as Claude Code's documentation says of Go tools, and the remedy it
  gives, `gh *` in `excludedCommands`, runs gh with the owner's full access. A lane needs no gh:
  claims and pushes go through git, and `land` through `fetch`, with the token `gh auth token`
  reads from the Keychain, which works in the sandbox. The Lanes section of AGENTS.md says that
  gh's network commands fail inside a lane on macOS.

### What bounds a lane, and what does not

What the lane policy bounds:

- Commands, and every program they start, `node -e` included, write only inside the lane's
  worktree, the temporary folder, the main checkout's git folder less the paths `denyWrite` names,
  and the caches above, and connect only to the hosts above and the person's own. Nothing retries
  them outside the sandbox, and the session does not start when the sandbox cannot.
- The session cannot switch to `bypassPermissions`. Asked for at the start, it is ignored, and the
  session runs in the person's default mode (S1).
- Neither a command nor Claude's file tools can change the lane's Claude Code configuration
  (`.claude/`, `.mcp.json`), the main checkout's git configuration and hooks, or bmad-lanes'
  snapshot cache, which programs outside the sandbox act on.
- Other processes' arguments and starting environment, as measured on macOS (S2): `ps` could not
  run and `pgrep` failed, and of 976 other processes a sandboxed command could read 3 through
  `sysctl(KERN_PROCARGS2)`, 2 of them its own parent processes inside the sandbox; outside the
  sandbox the same probe read 676 of 970. This holds for Claude Code 2.1.348 on macOS 27.2.1. No
  document promises it, sandbox-runtime #160 is still open, and a later version could differ, so
  each field test measures it again with the Claude Code version it runs. On Linux, the sandbox's
  PID namespace hides other processes.

What it does not bound:

- Claude's file tools, hooks, MCP servers and plugins run outside the sandbox. Permission rules
  govern the file tools; hooks and servers run with the owner's access. `auto` mode's classifier
  reviews actions, but it is a model's judgement, and by default it lets pushes and pull requests
  through.
- Sandboxed commands can read most of the owner's files, the owner's other projects included.
  `permissions.blockReadsOutsideWorkingDirectories` would stop that, and S1 measured what it takes:
  `allowRead` for npm's cache, uv's cache, uv's Python installations, gh's configuration folder and,
  on macOS, `~/Library/Keychains`. The policy leaves it out for now (decided 2026-12-17): five
  machine-specific paths, one of them the Keychain's folder, and Linux unmeasured. It is revisited
  with the separate GitHub identity for agents.
- Services on localhost. With `allowLocalBinding`, a lane's commands can connect to any port on
  localhost, so a local service that asks for no authentication, such as a debugger, can act for
  them outside the sandbox (Claude Code's docs, "A command fails to reach a server on localhost"),
  and a server a lane starts on a non-loopback address accepts connections from other machines.
- Most of the main checkout's `.git`, which a linked worktree's commands write, since its commits
  are written there. Claude Code's docs warn that a sandboxed command that can write a
  repository's `.git` can plant files that git later runs outside the sandbox, for the person,
  Claude Code or CI [sandbox-reference, "Git data written inside the sandbox"]. The policy denies
  writes to its configuration, hooks, pointer files and more (see the lists above); the object
  store, refs, `packed-refs`, logs and every lane's worktree folder stay writable, so a lane can
  move any branch of the clone, its own or another lane's.
- The object store's content. git hands back what an object file holds without checking it
  against its id: in a throwaway repository, after a committed blob's file was rewritten,
  `git cat-file -p`, `git show` and `git archive` all returned the new content, and only
  `git fsck` reported "hash-path mismatch" (measured 2026-12-17). A lane must write the store to
  commit, so it can replace the content of any object the clone already has. Anything checked out
  of the clone later outside the sandbox, by the person in the main checkout or by another lane's
  claim, can then carry the lane's content. `lanes` builds its snapshots from objects it checks
  against their ids, so it refuses rather than runs a changed `tickets.py`; nothing else checks.
  `git fsck` finds such a change. Bounding it needs an object store per lane, one a lane can read
  but not write, or a clone per lane in place of a worktree: a question for a later ADR.
- GitHub. A lane needs the owner's GitHub credentials to claim and to land, and git's and gh's stay
  readable in the sandbox. With them a lane can do whatever the owner's account can, such as merge
  a pull request, or change main's ruleset when the owner is an admin. The rule that agents never
  merge (ADR 0001) is what stops that. Only a separate GitHub identity for agents would bound it.
  That identity stays deferred, as ADR 0001 decided, although `--auto` and `--loop` are the
  unattended agents its condition names: the owner is the only person who merges, and the rule
  holds. The owner revisits it before `--loop` runs unattended overnight, or when a second person
  joins a project (decided 2026-12-16).

README and SECURITY.md say this in these terms.

### `--loop`

`start <lane> --loop` opens one session that runs the dev agent's unattended loop in the lane,
`/bmad-agent-dev UNATTENDED`, its menu item for ready tickets built with nobody watching. The rule
bmad-lanes installs already makes that loop take tickets from `.lanes/lanes ready` and claim each
before building it, so `start` claims nothing here. It checks that the lane holds no live claim,
and opens the session in `auto` mode with the lane policy and `LANES_PORT`, which stays the same
from ticket to ticket because it is derived from the lane id. The loop stops where BMAD's does: a
`hitl` ticket, a plan or done checkpoint, or nothing ready. The person watching answers.

BMAD's loop builds each ticket in a worker: "the host's headless or background session, or a
subagent where the host lets subagents nest" (`unattended_worker` in bmad-agent-dev's
`customize.toml`). Under the lane policy, a new `claude` process would need writes to its
configuration folder and the API's host, which the policy does not allow. The rule bmad-lanes
installs for bmad-agent-dev therefore also sets `unattended_worker`, a key of its `[workflow]`
table: start each worker as a subagent. Three layers of subagents hold the worker, its review's
subagents, and theirs.

### `/lanes:start`, for the person only

The plugin gains a skill, `/lanes:start <lane> <ticket> [--auto | --human]` or `<lane> --loop`,
with `disable-model-invocation: true`, so it runs only when a person types it. Like
`/lanes:new-lane`, it reads `version` from `.lanes/installed.json`, runs
`npx --yes bmad-lanes@<version> start ...` in the main checkout, and reports the result: the
session it opened, or the refusal and what it means. It refuses inside a lane's worktree, where
starting another lane is never the person's intent. It pre-approves no command, so the person also
approves the command itself. A session that is itself sandboxed may need to run `start` outside its
sandbox, because opening a terminal reaches the Herdr window or tmux's socket and Claude Code's own
folder; S3 checks this.

Each lane draws on the Claude account's usage and works under the owner's GitHub account, so
starting one stays the person's decision. On a Pro, Max or Ultra plan a lane draws on the plan's
included usage, whose session and weekly windows every lane on that account shares; it costs money
only through usage credits, when the owner has turned them on and a window runs out, or for a model
the plan bills to usage credits [costs; model-config, "Fable and usage credits"]. Under an API key
or a Console login every token is billed. The field test's builds came to $19.65 (ticket 3) and
$10.29 (ticket 4) by each session's own estimate at API prices, which Claude Code's docs call a
client-side estimate, "not relevant for billing purposes" on a subscription; both ran on Opus 5.5
under the owner's Ultra login, with no API key set. The Lanes section of AGENTS.md says that agents
do not start lanes.

### The contract stays version 1

`start` is not a verb of `lanes`, and `CONTRACT_VERSION` stays 1. The plugin's hooks keep renewing
claims in any session, launched by `start` or not.

### Tests

The suite puts stubs of `claude`, `herdr-app`, `tmux` and `osascript` on `PATH` before the first red
run, so no test opens a real session or terminal. Each stub records its arguments, folder and
environment. The tests check that:

- `start` runs `lanes` at the version origin/main pins, also when the lane's own `.lanes/lanes`
  pins another, with npx started in the user's own folder and `lanes` in the lane;
- `start` refuses an origin/main that pins a version older than 1.1.0;
- `start` refuses, before any git or `lanes` runs, when any recorded lane's `.git` file or
  `commondir` disagrees with the main checkout's record, read as git reads it, or the main
  checkout's git folder holds a `commondir`;
- `start` refuses to run inside a lane's worktree, a repository a lane made there included, and
  runs no git first;
- the policy names the pointer files of a stale record, which a dry run or `--loop` does not prune;
- `lanes` works in a lane whose snapshot cache it cannot write, and writes nothing there;
- the policy's write paths are the lane's own npm and uv caches, which its `env.sh` gives its Bash
  commands through `CLAUDE_ENV_FILE`, never the person's;
- `lanes` refuses a snapshot whose objects do not match their ids, and runs none of it;
- `start` prints the configuration folders and accounts it will use before it claims, and
  `--dry-run` prints them too;
- a refused or unreachable claim opens nothing and exits with lanes' code;
- a lane holding another ticket is refused before any claim;
- each terminal kind gets its command line, with `LANES_PORT`, `CLAUDE_CONFIG_DIR` and
  `GH_CONFIG_DIR` set through `env`, and no other variable of the caller's;
- `bg`, and a tmux server that `start` starts, get no `CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_EFFORT`
  or `CLAUDE_CODE_*` variable;
- a lane whose claim on another ticket is `landing` is refused, like one that is `held`;
- a Claude folder that is not signed in stops `start` before the claim;
- the policy passed with `--settings` is the one above, its `denyWrite` and `deny` naming the main
  checkout's git folder and the lane's worktree;
- a terminal that fails leaves the claim and prints the command;
- `--loop` refuses while the lane holds a claim;
- `--dry-run` writes no claim;
- `/lanes:start` sets `disable-model-invocation`, and both new skills pass the plugin's validator,
  which already runs in the suite.

## Measurements

The owner accepted this ADR on 2026-12-16, before these ran. Each runs before the part of `start`
it informs is built, and a result that contradicts a decision above goes back to the owner.

- S1, a lane's needs under the policy, on lanes-todo's story 5 (a CI test workflow), planned through
  BMAD and claimed in lane `a` from the shell on 2026-12-16 (decided that day). Three short probe
  sessions under the policy in the lane, which print exit codes and the first line of each error,
  measured what "The lane policy" lists: npm's and uv's caches, `allowLocalBinding`,
  `NODE_USE_ENV_PROXY`, gh, and git in a linked worktree. They also confirmed that a write to the
  home folder fails, that a host off the list is refused (`CONNECT tunnel failed, response 403`),
  and that the temporary folder and the worktree are writable. Measured separately: `start` must run
  the version origin/main pins ("`bmad-lanes start`"). The build then ran in a Herdr tab under the
  policy with those additions, as `bmad-build-auto ticket 5` in `auto` mode, from 20:43 to 21:22
  UTC (39 minutes). It renewed the claim three times, 11, 10 and 13 minutes apart, and landed from
  inside the sandbox: lanes-todo pull request #10, whose new `tests` check ran on the pull request
  itself and passed in 13 seconds, beside a passing ticket gate. Its transcript shows no command
  that asked to run outside the sandbox, no permission denial and no refused write. The sandbox
  refused two things, and the build worked around both: `raw.githubusercontent.com`, 8 times,
  which the policy now allows; and gh's calls to GitHub's API, 12 times, failing TLS as the probes
  had shown.
- S1's remainder, measured 2026-12-17 with Claude Code 2.1.351, in probe sessions run like S1's in
  lane `a` (Haiku, `auto` mode, the policy through `--settings`, one script whose rows print exit
  codes and the first line of each error):
  - A project's `allowedDomains` do not reach a lane. With a `.claude/settings.json` in the lane
    allowing `example.com`, the proxy refused it (`CONNECT tunnel failed, response 403`); in a
    control run whose `--settings` left out `allowUnsandboxedCommands: false`, the same entry let
    the connection through. Claude Code's documentation says so: once `allowUnsandboxedCommands`
    is `false` from managed settings or `--settings`, it ignores a repository's `allowedDomains`,
    `allowWrite`, `excludedCommands` and `allowLocalBinding` [sandbox-admin-config, "Limit how a
    repository can loosen Bash sandboxing"].
  - `disableBypassPermissionsMode` holds from `--settings`, without refusing. Asked for with
    `--permission-mode bypassPermissions` or `--dangerously-skip-permissions`, the session started,
    exited 0 and reported `permissionMode: auto`, the person's default; with the key left out of
    the same policy, both reported `bypassPermissions`.
  - `blockReadsOutsideWorkingDirectories` breaks a lane as the policy stands. It kept the lane from
    reading another project's file, but npx failed with `EPERM` on npm's cache, uv could not lock
    its cache, and git's gh credential helper could not read `~/.config/gh`, so fetch and push
    failed: `allowWrite` does not re-open a path for reading under the block. With
    `sandbox.filesystem.allowRead` naming npm's cache, uv's cache, uv's Python installations
    (`uv python dir`), gh's configuration folder and `~/Library/Keychains`, where gh's token is,
    every row passed and the other project stayed unreadable.
  - An organization account: slide3, a Team plan, has empty managed settings, and its policy limits
    cover features outside the sandbox (remote control, computer use, connector uploads). Under it
    the policy behaved as under the personal account, and both ways of asking for bypass again
    reported `auto`.
  - The main checkout's `.git`: Claude Code already refuses writes to its `config`, as to `hooks`.
    Its `HEAD`, `packed-refs`, `info/`, `objects/` and the lane's own `worktrees/a/` were writable.
    With `sandbox.filesystem.denyWrite` naming the main checkout's `config`, `hooks`, `info`,
    `HEAD` and `index`, all five refused writes, and a commit, a fetch, a dry-run push,
    `heartbeat`, `update-ref` and `worktree prune` in the lane still passed. The object store,
    refs, `packed-refs` and other lanes' worktree folders stay writable.
- After the security reviews of the build's first three commits, 2026-12-17, in lane `a` with Claude Code
  2.1.351: Claude Code refused a sandboxed command's writes to the worktree's `.git` file, its
  `worktrees/a/commondir`, `gitdir` and `config.worktree`, a new folder under `worktrees/`, the
  lane's `.claude/settings*.json`, `.claude/skills`, `.claude/agents`, `.claude/commands` and
  `.mcp.json`. It allowed a new `.npmrc` in the worktree, new folders at the top of the main
  checkout's `.git`, and writes into `<.git>/lanes/trees`, an existing snapshot's `tickets.py`
  included. Claude's Write tool, in `auto` mode, created a skill under the lane's `.claude/skills`
  with no denial. Under the policy above, the Write tool was refused for `.claude/skills` and
  `.mcp.json` ("File is in a directory that is denied by your permission settings"), a sandboxed
  `mkdir` in the snapshot cache failed, and this build's `lanes ready`, with no snapshot of main
  cached, answered from a snapshot of its own and left the cache as it was. A first version of the
  rules denied `Edit` on the whole of `<.git>`, to keep the Write tool out of it: the Write tool was
  refused there, but `git commit` and `git fetch` in the lane failed too (`index.lock` and
  `FETCH_HEAD` in `worktrees/a/`, "Operation not permitted"), since Claude Code applies `Edit` rules
  to sandboxed commands. With the rules above, the commit, a fetch and a dry-run push passed, a
  write to `worktrees/a/commondir` was refused, and the Write tool was refused in `<.git>/info`.
  With the list above, after the third review, the same git commands and `heartbeat` passed and a
  `mkdir` under the main checkout's `.git/remotes` was refused.
- S2, other processes on macOS, measured 2026-12-16 in the same probes (macOS 27.2.1, Claude Code
  2.1.348): `ps` could not run (`operation not permitted`) and `pgrep` failed (`sysmond service not
  found`). A Python probe tried `sysctl(KERN_PROCARGS2)` on every live process and counted
  successes, printing no contents: 3 of 976 inside the sandbox, 2 of them its own parent processes
  inside the sandbox; 676 of 970 for the same probe run outside it. See "What bounds a lane".
  Measured again on 2026-12-17 with Claude Code 2.1.351: 3 of 997, 2 of them its own parents.
- S3, terminals. Measured: a terminal from `hc run --no-parent` has no space or tab in the Herdr
  window, and `herdr-app do terminal.keep --terminal <t> --place tab` gives an existing one a tab;
  `herdr-app do tab.new --argv` starts one in a tab, which is how the S1 build was opened.
  Measured 2026-12-17 with tmux 3.8a, on a server of its own (`-L`): a session and a window started
  with the `env` prefix as separate arguments read the prefix's value and began in the `-c` folder;
  the server's first window also read a variable set only in the environment of the client that
  started the server, `CLAUDECODE` among them, and a later window did not read one set only in the
  second client's. Measured 2026-12-17 with Claude Code 2.1.351: `claude --bg`, run in lane `a`
  under the policy with `CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_EFFORT` and every `CLAUDE_CODE_*`
  variable removed, printed `backgrounded · <id> · <name>` and the commands that take the id;
  `claude agents` recorded the lane's worktree as its folder, and its Bash `pwd` printed the lane,
  so it made no worktree of its own. A control run with those variables left in started and ran
  there too: removing them is for the messaging token's sake, not needed to start. Measured
  2026-12-17 on macOS 27.2.1, with iTerm2 3.6.10 and Terminal 2.15, through `start`'s own
  `openTerminal` run from a Claude Code session in Herdr, an `echo` in place of the session: the
  first `iterm` run raised the Automation dialog, naming Herdr Core (`dev.herdr.core` 0.1.23, the
  app that owns the shell, not Herdr.app or `claude`) as wanting to control iTerm. `osascript`
  waited for the answer, 36 seconds, then opened the tab; it had also started iTerm, which was not
  running. Later runs opened a tab in under half a second, with no dialog. With Herdr Core's switch
  for iTerm turned off in System Settings › Privacy & Security › Automation, `osascript` failed in
  0.2 seconds with no dialog: `31:47: execution error: Not authorized to send Apple events to
  iTerm. (-1743)`. Terminal's first run also waited, 31 seconds, then opened a window; its second
  took 0.25 seconds. So `start` now says where that switch is when `osascript` reports -1743. Not measured: refusing in the dialog itself, Terminal with its switch off, and how long
  `osascript` waits when nobody answers. Still open: whether `/lanes:start` can open a terminal
  from a sandboxed session, which needs a release on npm and runs in the field test.
- S4, `--loop`: one ticket through the dev agent's loop with its worker as a subagent, under the
  policy. This one runs after the build, in the field test.

## Consequences

- A lane starts with one command, and a refusal stays in the shell that asked for it.
- A lane's commands that need another host or another path fail instead of prompting. A project's
  own settings cannot add one; the person adds the host to their user settings, where it reaches
  their other sessions too.
- A person who works under several Claude or GitHub accounts moves from switching them for the
  whole machine to one configuration folder per account, with the `lanes` plugin installed in each
  Claude folder. bmad-lanes ships the guidance, not the configuration.
- Lanes on one Claude account share that account's usage windows, so four lanes reach a limit
  about four times as fast as one. A lane that hits a limit stops until the window resets. It
  makes no tool calls meanwhile, so the plugin's hook renews nothing, and its agent claim lapses 30
  minutes after the last renewal; another lane may then take the ticket.
- On macOS a lane could not read other processes' arguments and environment with Claude Code
  2.1.348. Nothing documents that, so each field test measures it again.
- A lane can reach every service listening on localhost.
- `land` from inside a lane needs Node.js 24.5 or later, or 22.21 or later, for `fetch` to use the
  sandbox's proxy. bmad-lanes still runs on 22.18 outside a lane.
- gh's network commands fail inside a lane on macOS. A lane's work does not need them.
- A lane holds the owner's GitHub credentials. Merging stays the owner's by rule, as in ADR 0001,
  and a separate identity for agents waits until before `--loop` runs unattended overnight or a
  second person joins.
- A lane writes the main checkout's object store and refs, which the sandbox does not protect: it
  can move branches, and replace the content of objects the clone already has. `lanes` checks
  the objects it runs; nothing else does until a later ADR gives lanes an object store of their
  own.
- Each lane downloads the pinned bmad-lanes and `tickets.py`'s PyYAML once, into caches of its own.
- `start` runs on macOS and Linux, and on Windows only inside WSL2, where Claude Code's sandbox
  runs. `iterm` and `terminal` are macOS only.
- bmad-lanes now writes command lines for programs it does not own: Claude Code, `herdr-app`, tmux
  and `osascript`. Herdr's core is at 0.1.x. The stubs pin what the suite expects, so a change
  upstream shows in a field test, not in the suite.
- The lane policy lives in bmad-lanes' code and changes with the package.

## Alternatives considered

| Alternative | Outcome |
|---|---|
| claim inside the session, as today | rejected: a refusal lands in the transcript and halts the build there |
| Claude Code's own `--worktree` with `--tmux` | rejected: it makes worktrees under `.claude/worktrees/` on a branch of its own; a lane is `.lanes/worktrees/<name>`, detached at origin/main, and its name is part of the lane id |
| headless `claude -p` for `--auto` | rejected as the default: nobody can watch it; the field test used it |
| an allowlist as the boundary | rejected: `node -e` runs anything |
| denying `ps`, `pgrep`, `env` and `printenv` | rejected as a boundary: rules match a command as written, and the read is a system call |
| `--dangerously-skip-permissions` | rejected: Claude Code's help recommends it "only for sandboxes with no internet access", and a lane needs GitHub |
| sandbox settings written into the project's `.claude/settings.json` | rejected: a file the project owns, read by every session there; `--settings` writes nothing |
| a project's own hosts in its `.claude/settings.json` | not possible: under the policy Claude Code ignores a repository's `allowedDomains` (S1, and its documentation) |
| a file of hosts on origin/main that `start` reads, or a `--allow-host` flag | deferred: user settings suffice while no project needs a host of its own (decided 2026-12-17) |
| `permissions.blockReadsOutsideWorkingDirectories` in the policy | deferred: it works only with five machine-specific `allowRead` paths, the Keychain's folder among them (S1); revisited with the agents' GitHub identity |
| wrapping `claude` in sandbox-runtime with an edited profile | not needed while S2's result holds; it would mean editing a generated profile and nesting one sandbox in another |
| a separate macOS user, or a container, for lanes | documented as the way for a project that needs it; not built |
| guessing the terminal from the environment | rejected: an explicit setting behaves the same in Herdr, Ghostty, tmux and over SSH |
| relying on the terminal to pass the environment on | rejected: measured, tmux and Herdr give their server's |
| `--loop` workers as headless `claude` processes | rejected: from inside the lane policy a new `claude` process cannot write its configuration folder or reach the API |
| choosing the account per project in a file | deferred: the shell's `CLAUDE_CONFIG_DIR` and `GH_CONFIG_DIR` are enough so far |
| `gh auth switch`, or `claude auth logout` and `login`, per account | rejected: either changes the account for every terminal at once |
| a GitHub token passed to the lane in `GH_TOKEN` | rejected: any unsandboxed process of the user can read another's environment (S2's probe outside the sandbox read 676 of 970); `GH_CONFIG_DIR` names a folder, and gh reads the token from the Keychain |
| one plugin folder shared by every account's folder | rejected: each folder clears its own unused plugin versions, and `synced` holds each account's own plugins |
| a `bmad-lanes accounts` command that writes the configuration | deferred: shell and git configuration are the person's files; the skill proposes each change and the person approves it |
| `/lanes:start` that Claude may call on its own | rejected: each lane draws on the account's usage and works under the owner's GitHub account, so starting one is the person's decision |
| `start` calling the lane's own `.lanes/lanes` | rejected after S1: a lane left on an old branch keeps an old pin, which misread a landed claim |
| `gh *` in `excludedCommands`, so that gh works in a lane | rejected after S1: it runs gh with the owner's full access, and a lane needs no gh |
| `hc run` to open a Herdr terminal | replaced after S3: its terminal gets no tab in the Herdr window |
| fixed cache paths, `~/.npm` and `~/.cache/uv`, in the policy | rejected: npm and uv each report their cache, which a person may have moved |
| the person's npm and uv caches in `allowWrite`, as S1 ran | replaced after the security review: a lane could change installs and environments that run outside the sandbox; each lane has caches of its own |
| the lane's caches through settings `env` | rejected: settings `env` reaches the session's MCP servers and hooks, outside the sandbox; `CLAUDE_ENV_FILE` reaches Bash commands alone |
| an object store per lane, or a clone per lane | deferred to a later ADR: it would bound what a lane can change in objects the clone already has |

## Settled with the owner (2026-12-16)

1. Process information on macOS: accepted and documented, not a reason to refuse `--auto` there.
   S2 then measured the read blocked on the owner's Mac, so the ADR now lists it as bounded, with
   the version measured and a fresh measurement at each field test ("What bounds a lane").
2. A separate GitHub identity for agents: stays deferred, revisited before `--loop` runs
   unattended overnight or when a second person joins ("What bounds a lane").
3. S1: measured on lanes-todo's test-workflow ticket, built in a lane started by hand the way
   `start` would start it ("Measurements").
4. From the review: `start` reports the accounts it will use; `/lanes:accounts` adds a
   `use-<account>` command per terminal; `--human` under an `auto` default is stated; Herdr
   terminals are named after lane and ticket; the main checkout's `.git` is listed as not bounded.
5. The results of S1's probes, S2 and S3's Herdr part, applied at the owner's request while S1's
   build ran: `start` runs the version origin/main pins; the lane policy gains npm's and uv's
   caches, `allowLocalBinding` and `NODE_USE_ENV_PROXY`; gh stays out of a lane; Herdr tabs come
   from `herdr-app`; process reading on macOS moves to bounded and localhost to not bounded.
6. After S1's build, at the owner's request: `raw.githubusercontent.com` joins the policy's hosts,
   and the build's results are recorded under "Measurements".
7. On the build plan, 2026-12-17: a `landing` claim on another ticket refuses `start`, as a
   `held` one does; a Claude folder with no sign-in stops `start` before the claim, and a GitHub
   account with none gets a warning; `start` removes `CLAUDECODE` and `CLAUDE_CODE_*` from the
   environment it hands to `bg` and to a tmux server it starts ("The session's command").
8. After S1's remainder, 2026-12-17: a project's hosts go in the person's user settings, since a
   project's own settings cannot reach a lane; the policy gains `denyWrite` for the main
   checkout's `config`, `hooks`, `info`, `HEAD` and `index`; `blockReadsOutsideWorkingDirectories`
   stays out of the policy; `start` also removes `CLAUDE_PID` and `CLAUDE_EFFORT` where it removes
   `CLAUDE_CODE_*`.
9. After the security review of the build's push, 2026-12-17: each lane gets npm and uv caches of
   its own, given to its Bash commands alone through `CLAUDE_ENV_FILE`; `lanes` builds its
   snapshots from objects it checks against their ids; and a lane's power to replace objects in
   the clone's shared store is recorded as not bounded, with an object store per lane, or a clone
   per lane, left to a later ADR.
