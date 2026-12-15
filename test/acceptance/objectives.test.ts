/**
 * The parts of #87's definition of done that this hermetic suite cannot check, listed so the
 * suite's report shows them as open (`todo`) instead of leaving them out. Each maps to a row of
 * ADR 0001's "Objectives and their tests".
 */

import { test } from "node:test";

test("objective 6, visibility: the pull request list shows the same holders and waiting set as lanes status", {
  todo: "needs the GitHub adapter and a live repository; a draft is held, ready for review is waiting to land",
});

test("objective 7, upgrade path: one real v0.5 project migrated to v1, with the transcript kept", {
  todo: "plan step 5 on #87: BMAD's own migration, then the installer; checked by hand, transcript committed",
});
