/**
 * Not in the conformance suite: how this provider reads a project's own workflows to warn that
 * nothing runs its tests on pull requests (ADR 0006). It reads by lines, not with a YAML parser,
 * so each shape GitHub accepts for `on:` and for job names is tried here.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { pullRequestChecks, requireArgs, testChecks } from "../src/workflows.ts";

const JOBS = `jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - name: Run the tests
        run: npm test
  e2e:
    name: "end to end"
    runs-on: ubuntu-latest
    steps:
      - run: npm run e2e
`;

test("workflows: every way of naming pull_request as a trigger counts", () => {
  for (const on of ["on: pull_request", "on: [push, pull_request]", "on:\n  push:\n    branches: [main]\n  pull_request:", "'on':\n  pull_request: {}"]) {
    assert.deepEqual(pullRequestChecks(`name: ci\n${on}\n${JOBS}`), ["test", "end to end"], on);
  }
});

test("workflows: pull_request_target, push alone, or a comment do not count", () => {
  for (const on of ["on: pull_request_target", "on: [push]", "on:\n  push: # not pull_request\n"]) {
    assert.equal(pullRequestChecks(`name: ci\n${on}\n${JOBS}`), undefined, on);
  }
});

test("workflows: a job's check is its name, else its id; a step's name is not a job's", () => {
  assert.deepEqual(pullRequestChecks(`on: pull_request\n${JOBS}`), ["test", "end to end"]);
  const matrix = "on: pull_request\njobs:\n  unit:\n    name: unit (${{ matrix.node }})\n    strategy:\n      matrix:\n        node: [22, 24]\n";
  assert.deepEqual(pullRequestChecks(matrix), ["unit (${{ matrix.node }})"], "a computed name is listed as written");
});

test("workflows: checks from several workflows, each once, and the arguments that require them", () => {
  const r = testChecks([`on: push\n${JOBS}`, `on: pull_request\n${JOBS}`, `on: pull_request\njobs:\n  test:\n    runs-on: x\n`]);
  assert.deepEqual(r, { found: true, checks: ["test", "end to end"] });
  assert.deepEqual(testChecks([`on: push\n${JOBS}`]), { found: false, checks: [] });
  assert.equal(requireArgs(["test", "end to end"]), '--require-check test --require-check "end to end"');
});
