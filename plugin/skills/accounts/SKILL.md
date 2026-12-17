---
description: Set up several Claude Code and GitHub accounts side by side, one per terminal, so that each bmad-lanes lane runs under the right ones. Use when the user works under more than one Claude or GitHub account, or when a lane ran under the wrong account.
argument-hint: "[check | <account name>]"
---

A lane runs as the Claude account and the GitHub account of the shell that ran `bmad-lanes start`:
Claude Code's from `CLAUDE_CONFIG_DIR`, gh's from `GH_CONFIG_DIR`, and git's from the
repository's own configuration. bmad-lanes manages none of them. This guide sets them up, under
three rules for every step:

- Show each change to a file of the user's (a shell startup file, `~/.gitconfig`, a Claude folder)
  as a diff, and make it only when they agree. Copy the file to `<file>.bak-<date>` first.
- Never print a token: never run `gh auth token` yourself, `gh auth status --show-token`, or `env`
  or `export` with no arguments.
- Change nothing for the whole machine: no `gh auth switch`, no `git config --global user.email`,
  no `claude auth logout`.

With `check`, do step 5 only.

1. Ask which accounts the user works under, and for what: personal, each client. Then read what is
   set up, printing no secret: `claude auth status --text` for the default folder and under each
   `CLAUDE_CONFIG_DIR` they name, `gh auth status` without `--show-token`, and
   `git config --global --show-origin --get-regexp '^(includeif|url|credential)\.'`.

2. Claude Code: one configuration folder per account, such as `~/.claude-<account>`.
   - Sign in once per folder, with the browser already signed in to that account:
     `CLAUDE_CONFIG_DIR=<folder> claude auth login`. The sign-in authorizes whichever claude.ai
     account the browser holds, whatever was asked for, so check afterwards with
     `CLAUDE_CONFIG_DIR=<folder> claude auth status --text`.
   - Copy the user's setup in, after listing it: marketplaces and plugins installed under that
     folder with `claude plugin marketplace add <source>` and
     `claude plugin install <plugin> --scope user` (never by copying the plugin cache: each folder
     clears its own), `settings.json` copied, the user `CLAUDE.md` and skills linked, MCP servers
     added. Before copying into a client's folder, list the MCP servers and plugins that send
     queries or content to a third party, and let the user leave any out.
   - Install the `lanes` plugin at user scope in every folder that starts lanes.
   - Each project is trusted once per account: open Claude Code there once under that folder, or a
     project's permission rules are ignored.

3. GitHub: one gh configuration folder per GitHub account, such as `~/.config/gh-<account>`, chosen
   with `GH_CONFIG_DIR`. A folder whose `hosts.yml` names the account uses the token gh already
   keeps for it in the Keychain. For each organization whose repositories belong to an account
   other than the default, in `~/.gitconfig`:
   - `url."https://<user>@github.com/<org>/".insteadOf = "https://github.com/<org>/"`, and a
     credential helper for `https://<user>@github.com` that answers git with that account's token
     from gh, such as `!f() { test "$1" = get && echo "password=$(gh auth token -u <user>)"; }; f`;
   - `includeIf "hasconfig:remote.*.url:https://github.com/<org>/**"`, and the same for
     `https://<user>@github.com/<org>/**`, each including a file that sets that account's
     `user.email`.

4. A command per account in the user's shell startup file, `use-<account>`, that exports
   `CLAUDE_CONFIG_DIR` and, where the account has its own GitHub account, `GH_CONFIG_DIR`, for the
   current terminal. A `bmad-lanes start` typed after it runs its lane under that account. An alias
   that sets the variable for `claude` alone does not reach a `start` typed beside it.

5. Check each account in one of its projects, after `use-<account>`: the Claude account
   (`claude auth status --text`), gh's active account (`gh auth status --active`), the
   repository's commit email (`git config user.email`), whether its remote answers
   (`git ls-remote origin HEAD`), the plugins enabled (`claude plugin list`), and whether the user
   instructions load. Then `npx --yes bmad-lanes@<version> start <lane> <ticket> --dry-run`, with
   `version` from `.lanes/installed.json`, prints the accounts a lane started there would run as,
   and changes nothing.
