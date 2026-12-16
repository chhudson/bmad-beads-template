/**
 * The ticket-gate workflow the installer writes into projects (assets/github/workflows/), and this
 * repository's own CI (.github/workflows/test.yml). Neither can run here, so these tests check what
 * each must and must not do, and each check is shown to catch a planted mistake.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { REPO_ROOT } from "./support/paths.ts";
import { run } from "./support/proc.ts";
import { checkCi, checkWorkflow } from "./support/workflow-checks.ts";

const FILE = join(REPO_ROOT, "assets", "github", "workflows", "lanes-gate.yml");
const CI = join(REPO_ROOT, ".github", "workflows", "test.yml");

test("workflow: the ticket gate passes every security check", async () => {
  assert.deepEqual(checkWorkflow(await readFile(FILE, "utf8")), []);
});

test("workflow: each check catches the mistake it is for", async () => {
  const good = await readFile(FILE, "utf8");
  const plant = (from: string, to: string): string => {
    assert.ok(good.includes(from), `the workflow no longer contains ${from}`);
    return good.replace(from, to);
  };
  const cases: Array<[string, string, RegExp]> = [
    [
      "a branch name interpolated into the script",
      plant('--branch "$HEAD_REF"', "--branch ${{ github.head_ref }}"),
      /inside run/,
    ],
    ["the pull_request_target trigger", plant("  pull_request:\n", "  pull_request_target:\n"), /pull_request_target/],
    [
      "an action pinned to a tag",
      plant("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1", "actions/checkout@v7"),
      /not pinned/,
    ],
    ["a write token", plant("  contents: read\n", "  contents: write\n"), /read-only/],
    [
      "npm run inside the pull request's checkout",
      plant("        working-directory: ${{ runner.temp }}\n", ""),
      /package manager inside the checkout/,
    ],
    ["a job widening its token", plant("    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    permissions: write-all\n"), /own permissions/],
    ["setup-uv's cache left on", plant("          enable-cache: false\n", ""), /enable-cache/],
  ];
  for (const [what, text, expected] of cases) {
    const problems = checkWorkflow(text);
    assert.ok(problems.some((p) => expected.test(p)), `${what} went unnoticed: ${JSON.stringify(problems)}`);
  }
});

test("workflow: the check is named for branch protection, and the installer has one version to fill in", async () => {
  const text = await readFile(FILE, "utf8");
  const wf = parse(text) as { jobs: { gate: { name: string; steps: Array<{ run?: string; env?: Record<string, string> }> } } };
  assert.equal(wf.jobs.gate.name, "ticket gate");
  const gate = wf.jobs.gate.steps.find((s) => s.run?.includes(" gate "));
  assert.match(gate?.run ?? "", /^"\$RUNNER_TEMP\/bmad-lanes\/node_modules\/\.bin\/lanes" gate /, "the gate runs the copy installed outside the checkout");
  assert.equal(gate?.env?.["HEAD_REF"], "${{ github.head_ref }}");
  assert.match(gate?.run ?? "", /--branch "\$HEAD_REF"/);
  assert.equal(text.split("__LANES_VERSION__").length - 1, 1);
});

test("ci: reports the check main requires, \"test\", with a read-only token and pinned actions", async () => {
  assert.deepEqual(checkCi(await readFile(CI, "utf8")), []);
});

test("ci: each check catches the mistake it is for", async () => {
  const good = await readFile(CI, "utf8");
  const plant = (from: string, to: string): string => {
    assert.ok(good.includes(from), `the CI workflow no longer contains ${from}`);
    return good.replace(from, to);
  };
  const cases: Array<[string, string, RegExp]> = [
    ["the job renamed", plant("\n  test:\n", "\n  tests:\n"), /no job "test"/],
    ["the job given a display name", plant("  test:\n    runs-on:", "  test:\n    name: unit tests\n    runs-on:"), /must be reported as "test"/],
    ["the pull_request_target trigger", plant("  pull_request:\n", "  pull_request_target:\n"), /pull_request_target/],
    ["a write token", plant("  contents: read\n", "  contents: write\n"), /read-only/],
    [
      "an action pinned to a tag",
      plant("astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2", "astral-sh/setup-uv@v10"),
      /not pinned/,
    ],
    ["a checkout that keeps the token", plant("          persist-credentials: false\n", ""), /persist-credentials/],
    ["setup-uv's cache left on", plant("          enable-cache: false\n", "          enable-cache: auto\n"), /enable-cache/],
  ];
  for (const [what, text, expected] of cases) {
    const problems = checkCi(text);
    assert.ok(problems.some((p) => expected.test(p)), `${what} went unnoticed: ${JSON.stringify(problems)}`);
  }
});

test("workflow: actionlint finds nothing", async (t) => {
  let r;
  try {
    r = await run("actionlint", [FILE, CI], { cwd: REPO_ROOT });
  } catch {
    t.skip("actionlint is not installed");
    return;
  }
  assert.equal(r.code, 0, r.stdout + r.stderr);
});
