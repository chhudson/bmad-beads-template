# lanes, the bmad-lanes plugin for Claude Code

Parallel lanes for a BMAD 7 project: each lane is a git worktree that claims one ticket, builds
it, and lands it through a pull request. The plugin adds:

- a session-start hook that renews the lane's claim when it is due and tells Claude which
  ticket the lane holds, or that it holds none, or that another lane took it over;
- a background hook that keeps the claim renewed while Claude works, asking at most once every
  10 minutes, and speaks up only when the claim is lost;
- skills: `/lanes:ready`, `/lanes:status`, `/lanes:claim`, `/lanes:land`, `/lanes:release`,
  `/lanes:new-lane`, `/lanes:setup`, `/lanes:start`, which starts a lane in a new terminal and
  runs only when you type it, and `/lanes:accounts`, which sets up several Claude and GitHub
  accounts side by side.

A project needs bmad-lanes installed first (`/lanes:setup`, or `npx bmad-lanes install`): the
plugin runs the project's own `.lanes/lanes`. A lane without the plugin still works and is still
guarded; the plugin saves steps.

Install: `/plugin marketplace add chhudson/bmad-lanes`, then
`/plugin install lanes@bmad-lanes` at user scope (from a shell:
`claude plugin install lanes@bmad-lanes --scope user`). A lane is its own checkout: a
project-scope install lives in the main checkout's `.claude/settings.json` and reaches a lane only
once that file is committed and on the lane's branch. In a lane without the plugin, `/lanes:claim`
is an unknown command. The hooks run with Node 22.18 or later, and do nothing outside a
bmad-lanes project.
