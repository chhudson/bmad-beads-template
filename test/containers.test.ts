/**
 * Which top folders of a BMAD plan this provider reads as ticket containers: the ones BMAD 7.2.1's
 * `tickets.py` reads (`CONTAINER_DIR_RE`, and a `<folder>.md` of their own, which the gate tests
 * check). Not in the conformance suite: it tests this provider's reading of BMAD's layout.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTAINER_NAME } from "../src/bmad.ts";

test("containers: a program, initiative or epic folder is a container; BMAD's migration record and the backlog are not", () => {
  // lanes-todo plans in a top-level epic, slide3-os in an initiative: both kinds must stay containers.
  for (const name of ["initiative-shop", "initiative-slide3-os", "epic-todo-list", "program-2027"]) {
    assert.ok(CONTAINER_NAME.test(name), `${name} is a container`);
  }
  for (const name of ["migration-v6-v7", "backlog", "archive", "initiative", "epic-", "epics-old", "my-initiative-x"]) {
    assert.ok(!CONTAINER_NAME.test(name), `${name} is no container`);
  }
});
