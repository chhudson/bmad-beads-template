# lanes, the bmad-lanes plugin for Claude Code

Parallel lanes for a BMAD 7 project: each lane is a git worktree that claims one ticket, builds
it, and lands it through a pull request. The plugin adds:

- a session-start hook that renews the lane's claim and tells Claude which ticket the lane
  holds, or that it holds none, or that another lane took it over;
- a background hook that keeps the claim renewed while Claude works, at most once every 10
  minutes, and speaks up only when the claim is lost;
- skills: `/lanes:ready`, `/lanes:status`, `/lanes:claim`, `/lanes:land`, `/lanes:release`,
  `/lanes:new-lane` and `/lanes:setup`.

A project needs bmad-lanes installed first (`/lanes:setup`, or `npx bmad-lanes install`): the
plugin runs the project's own `.lanes/lanes`. A lane without the plugin still works and is still
guarded; the plugin saves steps.

Install: `/plugin marketplace add chhudson/bmad-beads-template`, then
`/plugin install lanes@bmad-lanes`. The hooks run with Node 22.18 or later.
