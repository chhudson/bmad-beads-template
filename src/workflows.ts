/**
 * The project's own GitHub Actions workflows, read for one question: does anything besides the
 * ticket gate run on pull requests, and under which check names (ADR 0006)? The answer only shapes
 * a warning, so the reading is by lines, not a YAML parser: bmad-lanes ships with no dependencies.
 *
 * A workflow counts when its triggers, the text before `jobs:`, name `pull_request`. A workflow
 * that only runs on `pull_request_target` does not count: that event runs with the base branch's
 * secrets, which is not how a project's tests should run. An Actions job reports a check under its
 * `name:`, or under its id when it has none; a name built from `${{ }}` is listed as written.
 */

/** The check names a workflow's jobs report on pull requests, or undefined when it does not run on them. */
export function pullRequestChecks(text: string): string[] | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, ""));
  const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  const head = (jobsAt === -1 ? lines : lines.slice(0, jobsAt)).join("\n");
  if (!/\bpull_request\b(?!_)/.test(head) || jobsAt === -1) return undefined;

  const body = lines.slice(jobsAt + 1);
  const keyAt = (l: string): { indent: number; id: string } | undefined => {
    const m = /^(\s+)([A-Za-z_][\w-]*):\s*$/.exec(l);
    return m?.[1] && m[2] ? { indent: m[1].length, id: m[2] } : undefined;
  };
  const indent = body.map(keyAt).find((k) => k !== undefined)?.indent;
  if (indent === undefined) return [];
  const checks: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const line = body[i] ?? "";
    if (/^\S/.test(line)) break; // the next top-level key ends the jobs
    const key = keyAt(line);
    if (!key || key.indent !== indent) continue;
    let name: string | undefined;
    for (let j = i + 1; j < body.length; j++) {
      const inner = body[j] ?? "";
      if (/^\S/.test(inner) || (keyAt(inner)?.indent ?? Infinity) <= indent) break;
      const m = /^(\s+)name:\s*(.+?)\s*$/.exec(inner);
      if (m?.[1]?.length === indent + 2 && m[2]) {
        name = m[2].replace(/^(['"])(.*)\1$/, "$2");
        break;
      }
    }
    checks.push(name ?? key.id);
  }
  return checks;
}

/** The check names of every workflow given that runs on pull requests, in order, each once. */
export function testChecks(workflows: Iterable<string>): { found: boolean; checks: string[] } {
  let found = false;
  const checks: string[] = [];
  for (const text of workflows) {
    const these = pullRequestChecks(text);
    if (these === undefined) continue;
    found = true;
    for (const c of these) if (!checks.includes(c)) checks.push(c);
  }
  return { found, checks };
}

/**
 * Whether a check name may be repeated in a note or in a suggested command. Names come from the
 * repository's workflows, which anyone whose change merges can write, and a person or an agent
 * reads the note and may paste the command. So only plain names are repeated: letters, digits,
 * spaces and a little punctuation, nothing a shell expands or a template fills in, and short. A
 * plain sentence can still read as an instruction; the length cap keeps it short, and the
 * workflows on main were reviewed before they merged.
 */
export function repeatable(name: string): boolean {
  return /^[\w .,:()[\]\/+-]{1,60}$/.test(name);
}

/**
 * `--require-check <name>` for each name. A name that is not plain goes in single quotes, inside
 * which a shell expands nothing; a quote in it is closed, escaped and reopened.
 */
export function requireArgs(checks: readonly string[]): string {
  return checks.map((c) => `--require-check ${/^[\w./-]+$/.test(c) ? c : `'${c.replaceAll("'", "'\\''")}'`}`).join(" ");
}
