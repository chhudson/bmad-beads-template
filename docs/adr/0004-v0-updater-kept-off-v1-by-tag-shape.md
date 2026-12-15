# ADR 0004: v0's updater is kept off v1 by the shape of its tags, and v0.5.2 follows 1.0

- Status: proposed (2026-12-15)
- Amends: ADR 0001, "Consequences", the bullet on v0.5.2
- Evidence: spike 6 in the private spikes repository (`spikes/06-upgrade-rehearsal/transcript-side-checks.md`): two dry runs of a real v0.5.0 project's updater against a scratch clone of this repository.

## Context

ADR 0001 has v0.5.2 released before v1.0.0 is tagged, to stop v0's updater from moving a project to 1.0 by itself and to point to the upgrade guide. v0's updater (`update_from_template.py`) moves a project to the newest tag shaped exactly `vX.Y.Z`. A release can only change the updater a project already has once the project takes that release, so v0.5.2 could not have protected projects on v0.5.1 or older, which is every v0 project today.

Measured on 2026-12-15: with v1 tagged `v1.0.0`, a v0.5.0 project's updater would have merged 72 files of bmad-lanes' own source into the project, with 5 conflicts. With v1 tagged `bmad-lanes--v1.0.0`, the same updater offered the ordinary v0.5.1 update.

The upgrade guide's commands (`npx bmad-lanes remove-v0`, `npx bmad-lanes install`) work only once bmad-lanes 1.0 is on npm. Until then npm holds a placeholder with no code.

## Decision

- bmad-lanes releases are tagged `bmad-lanes--v<version>`, never `v<version>`, in this repository. That keeps every v0 updater, old ones included, off v1. The plugin's own tags (`lanes--v<version>`) already have that shape.
- v0.5.2 is released after bmad-lanes 1.0.0 is on npm, not before. Its `UPGRADING.md` section, which v0's updater prints to every project that takes it, points to the upgrade guide as released at `bmad-lanes--v1.0.0`, so what it says works the day it is read. It also gives v0.5.1's notes the `## v0.5.1` heading they lacked, so the updater prints them too.

## Consequences

- `npm version` creates a `v<version>` tag, so the release checklist sets versions by hand or with `--no-git-tag-version`.
- Between 1.0.0 and v0.5.2, a v0 project learns of bmad-lanes only from the README or the release page, not from its updater. Nothing breaks in that window: the updater does not see v1.
- v0 keeps its own `vX.Y.Z` tags for any later fix release.
