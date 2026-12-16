/**
 * What a workflow lanes ships, and this repository's own CI, must never do, as checks that return
 * the problems they find. GitHub's "Security hardening for GitHub Actions" is the source of each
 * rule.
 */

import { parse } from "yaml";

const PINNED = /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/;

type Obj = Record<string, unknown>;

function obj(x: unknown): Obj {
  return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Obj) : {};
}

function triggers(wf: Obj): string[] {
  const on = wf["on"];
  return typeof on === "string" ? [on] : Array.isArray(on) ? on.map(String) : Object.keys(obj(on));
}

function steps(job: unknown): Obj[] {
  const s = obj(job)["steps"];
  return Array.isArray(s) ? s.map(obj) : [];
}

/** The rules every workflow here keeps: a read-only token, pinned actions, no ${{ }} in a script. */
function hardening(wf: Obj, text: string): string[] {
  const problems: string[] = [];
  const perms = wf["permissions"];
  if (JSON.stringify(perms) !== JSON.stringify({ contents: "read" })) {
    problems.push(`permissions ${JSON.stringify(perms)}: the token must be read-only, { contents: read }`);
  }
  for (const [id, job] of Object.entries(obj(wf["jobs"]))) {
    if (obj(job)["permissions"] !== undefined) problems.push(`job ${id} sets its own permissions`);
    steps(job).forEach((s, i) => {
      const uses = s["uses"];
      if (typeof uses === "string" && !PINNED.test(uses)) problems.push(`job ${id} step ${i}: ${uses} is not pinned to a commit SHA`);
      const run = s["run"];
      if (typeof run === "string" && run.includes("${{")) {
        problems.push(`job ${id} step ${i}: \${{ }} inside run: puts outside text into the script; pass it through env`);
      }
      // setup-uv caches by default on pull_request runs, keyed on Python lock files a BMAD project
      // does not have: the cache is never invalidated, every run carries a warning annotation, and
      // the Actions cache is written from pull request runs. Nothing here needs it.
      if (typeof uses === "string" && uses.startsWith("astral-sh/setup-uv@") && obj(s["with"])["enable-cache"] !== false) {
        problems.push(`job ${id} step ${i}: setup-uv caches by default; set enable-cache: false`);
      }
    });
  }
  for (const line of text.split("\n")) {
    if (/^\s*-?\s*uses:\s*\S+@[0-9a-f]{40}\s*$/.test(line)) problems.push(`no version comment on: ${line.trim()}`);
  }
  return problems;
}

export function checkWorkflow(text: string): string[] {
  const wf = obj(parse(text));
  const problems: string[] = [];
  for (const t of triggers(wf)) {
    if (t !== "pull_request") problems.push(`trigger "${t}": the gate runs on pull_request only, never pull_request_target`);
  }
  problems.push(...hardening(wf, text));
  for (const [id, job] of Object.entries(obj(wf["jobs"]))) {
    steps(job).forEach((s, i) => {
      const run = s["run"];
      // The checkout is the pull request's: an .npmrc there would choose npm's registry.
      if (typeof run === "string" && /(^|[\s;&|(])(npm|npx|pnpm|yarn)\s/.test(run) && s["working-directory"] !== "${{ runner.temp }}") {
        problems.push(`job ${id} step ${i}: runs a package manager inside the checkout; set working-directory: \${{ runner.temp }}`);
      }
    });
  }
  return problems;
}

/**
 * This repository's CI (.github/workflows/test.yml). Main's branch protection requires the check
 * named "test", so the job must report exactly that. It runs the pull request's own code by design,
 * so the gate's rule about package managers does not apply; the token and the checkout stay bare.
 */
export function checkCi(text: string): string[] {
  const wf = obj(parse(text));
  const problems: string[] = [];
  for (const t of triggers(wf)) {
    if (t !== "pull_request" && t !== "push") problems.push(`trigger "${t}": CI runs on pull_request and push only, never pull_request_target`);
  }
  problems.push(...hardening(wf, text));
  const job = obj(wf["jobs"])["test"];
  if (job === undefined) problems.push(`no job "test": main's branch protection requires that check`);
  else if (obj(job)["name"] !== undefined && obj(job)["name"] !== "test") {
    problems.push(`job test is named ${JSON.stringify(obj(job)["name"])}: the check must be reported as "test"`);
  }
  for (const [id, j] of Object.entries(obj(wf["jobs"]))) {
    steps(j).forEach((s, i) => {
      if (typeof s["uses"] === "string" && s["uses"].startsWith("actions/checkout@") && obj(s["with"])["persist-credentials"] !== false) {
        problems.push(`job ${id} step ${i}: the checkout keeps the token; set persist-credentials: false`);
      }
    });
  }
  return problems;
}
