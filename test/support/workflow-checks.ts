/**
 * What a workflow lanes ships must never do, as checks that return the problems they find.
 * GitHub's "Security hardening for GitHub Actions" is the source of each rule.
 */

import { parse } from "yaml";

const PINNED = /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/;

type Obj = Record<string, unknown>;

function obj(x: unknown): Obj {
  return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Obj) : {};
}

export function checkWorkflow(text: string): string[] {
  const problems: string[] = [];
  const wf = obj(parse(text));

  const on = wf["on"];
  const triggers = typeof on === "string" ? [on] : Array.isArray(on) ? on.map(String) : Object.keys(obj(on));
  for (const t of triggers) {
    if (t !== "pull_request") problems.push(`trigger "${t}": the gate runs on pull_request only, never pull_request_target`);
  }

  const perms = wf["permissions"];
  if (JSON.stringify(perms) !== JSON.stringify({ contents: "read" })) {
    problems.push(`permissions ${JSON.stringify(perms)}: the token must be read-only, { contents: read }`);
  }

  for (const [id, job] of Object.entries(obj(wf["jobs"]))) {
    const j = obj(job);
    if (j["permissions"] !== undefined) problems.push(`job ${id} sets its own permissions`);
    const steps = Array.isArray(j["steps"]) ? j["steps"] : [];
    steps.forEach((step, i) => {
      const s = obj(step);
      const uses = s["uses"];
      if (typeof uses === "string" && !PINNED.test(uses)) problems.push(`job ${id} step ${i}: ${uses} is not pinned to a commit SHA`);
      const run = s["run"];
      if (typeof run === "string" && run.includes("${{")) {
        problems.push(`job ${id} step ${i}: \${{ }} inside run: puts outside text into the script; pass it through env`);
      }
      // The checkout is the pull request's: an .npmrc there would choose npm's registry.
      if (typeof run === "string" && /(^|[\s;&|(])(npm|npx|pnpm|yarn)\s/.test(run) && s["working-directory"] !== "${{ runner.temp }}") {
        problems.push(`job ${id} step ${i}: runs a package manager inside the checkout; set working-directory: \${{ runner.temp }}`);
      }
    });
  }

  for (const line of text.split("\n")) {
    if (/^\s*-?\s*uses:\s*\S+@[0-9a-f]{40}\s*$/.test(line)) problems.push(`no version comment on: ${line.trim()}`);
  }
  return problems;
}
