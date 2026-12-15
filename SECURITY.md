# Security

## Reporting a vulnerability

Report it privately through GitHub's private vulnerability reporting:
[Security → Report a vulnerability](https://github.com/chhudson/bmad-beads-template/security/advisories/new).
Please don't open a public issue for it.

This covers this repository's own code: the `lanes` command, the installer, the Claude Code plugin
and the workflows they ship. Problems in BMAD Method itself belong to
[BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD).

v0.x (BMAD 6 and beads) is maintained on the `v0` branch. Its `SECURITY.md` lists what the
template runs without asking.

## What claims and the ticket gate guarantee

Claims coordinate lanes that cooperate. They do not authenticate anyone. A claim is a ref under
`refs/claims/` that anyone with push access to the repository can write, delete or forge, naming
any lane. The lease on each update stops two honest lanes from taking one ticket at once; it does
not stop a writer from lying. Tier 1 rests on that (ADR 0001): everyone who can push is trusted,
and the owner's review and merge is the control. Needing claimants without write access is one
of ADR 0001's triggers for tier 2.

The ticket gate runs BMAD's code (`_bmad/`) only from the pull request's base, never from the
branch, and fails when it cannot read the branch's plan. A pull request can still change the
workflow that runs the gate, because a `pull_request` workflow runs the branch's copy of it. The
gate catches mistakes and stale lanes. It does not stop the author of a pull request.
