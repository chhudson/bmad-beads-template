/**
 * Runs the `lanes` command under test and checks its results against the contract.
 *
 * The command is this repository's `src/cli.ts` unless LANES_CMD names another provider: a
 * path to an executable, or a JSON array such as `["node", "/path/to/cli.js"]`. That is how a
 * second provider runs the same suite (#87 objective 9).
 */

import { AssertionError } from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { basename, join } from "node:path";
import {
  EXIT,
  type Failure,
  type FailureReason,
  type Output,
  type Outputs,
  type Refusal,
  type RefusalReason,
  type Verb,
} from "../../src/contract.ts";
import { REPO_ROOT } from "./paths.ts";
import { run, type RunResult } from "./proc.ts";
import { checkOutput, checkRefusal } from "./shapes.ts";

export function lanesCommand(): string[] {
  const raw = process.env["LANES_CMD"]?.trim();
  if (!raw) return [process.execPath, join(REPO_ROOT, "src", "cli.ts")];
  if (!raw.startsWith("[")) return [raw];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((x) => typeof x === "string")) {
    throw new Error(`LANES_CMD must be a path or a JSON array of strings, got ${raw}`);
  }
  return parsed;
}

export interface LanesResult extends RunResult {
  args: string[];
  cwd: string;
  /** stdout parsed as one JSON object, or undefined when it is not one. */
  json: Output | undefined;
}

function parseOne(stdout: string): Output | undefined {
  try {
    const x: unknown = JSON.parse(stdout.trim());
    return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Output) : undefined;
  } catch {
    return undefined;
  }
}

export async function lanes(cwd: string, env: NodeJS.ProcessEnv, args: string[]): Promise<LanesResult> {
  const [cmd, ...pre] = lanesCommand() as [string, ...string[]];
  const r = await run(cmd, [...pre, ...args], { cwd, env });
  return { ...r, args, cwd, json: parseOne(r.stdout) };
}

/** Starts the command and returns at once, for tests that kill it part way. */
export function spawnLanes(cwd: string, env: NodeJS.ProcessEnv, args: string[]): ChildProcess {
  const [cmd, ...pre] = lanesCommand() as [string, ...string[]];
  return spawn(cmd, [...pre, ...args], { cwd, env, stdio: "ignore" });
}

export function explain(r: LanesResult): string {
  const out = r.stdout.trim() || "(no stdout)";
  const err = r.stderr.trim() ? ` | stderr: ${r.stderr.trim().slice(0, 600)}` : "";
  return `lanes ${r.args.join(" ")} in ${basename(r.cwd)} exited ${r.code ?? r.signal}: ${out}${err}`;
}

function must(cond: boolean, message: string, r: LanesResult): asserts cond {
  if (!cond) throw new AssertionError({ message: `${message}\n  ${explain(r)}` });
}

/** The verb succeeded (exit 0) and its output has the contract's shape. */
export function expectOk<V extends Verb>(r: LanesResult, verb: V): Outputs[V] {
  must(r.json !== undefined, `lanes ${verb} must print one JSON object`, r);
  must(r.code === EXIT.ok && r.json.ok === true && r.json.verb === verb, `expected lanes ${verb} to succeed`, r);
  checkOutput(verb, r.json);
  return r.json as Outputs[V];
}

/** The verb was understood and declined (exit 3) for `reason`, with the contract's shape. */
export function expectRefused(r: LanesResult, verb: Verb, reason: RefusalReason): Refusal {
  must(r.json !== undefined, `lanes ${verb} must print one JSON object`, r);
  must(
    r.code === EXIT.refused && r.json.ok === false && r.json.reason === reason && r.json.verb === verb,
    `expected lanes ${verb} to be refused (exit ${EXIT.refused}) for "${reason}"`,
    r,
  );
  checkRefusal(r.json);
  return r.json as Refusal;
}

/** The verb failed with `reason` and its exit code. */
export function expectFailure(r: LanesResult, reason: FailureReason): Failure {
  const code = { error: EXIT.error, unsupported: EXIT.unsupported, unreachable: EXIT.unreachable }[reason];
  must(r.json !== undefined, "lanes must print one JSON object, even on failure", r);
  must(
    r.code === code && r.json.ok === false && r.json.reason === reason,
    `expected a "${reason}" failure (exit ${code})`,
    r,
  );
  return r.json as Failure;
}
