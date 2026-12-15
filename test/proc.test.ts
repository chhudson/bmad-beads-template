/**
 * Running a child process: one that exits without reading its input must not take lanes down.
 * Under load, a fast `git` exited before lanes had written to its stdin, and the EPIPE that
 * followed killed lanes with no output.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/proc.ts";
import { run as harnessRun } from "./support/proc.ts";

const BIG = "x".repeat(10 * 1024 * 1024); // far past a pipe's buffer, so the write must fail

for (const [name, fn] of [
  ["src/proc.ts", run],
  ["test/support/proc.ts", harnessRun],
] as const) {
  test(`${name}: a child that exits without reading its input is reported, not fatal`, async () => {
    const r = await fn("true", [], { cwd: process.cwd(), input: BIG });
    assert.equal(r.code, 0);
  });

  test(`${name}: with no input, the child gets no stdin`, async () => {
    const r = await fn("sh", ["-c", "cat; echo done"], { cwd: process.cwd() });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "done\n");
  });
}
