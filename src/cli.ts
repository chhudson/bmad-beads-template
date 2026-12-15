#!/usr/bin/env node
/**
 * `lanes <verb> [args]`: one JSON object on stdout, and an exit code from the contract's table
 * (src/contract.ts). Errors never escape as stack traces: each becomes a Failure or a Refusal.
 */

import { parseArgs } from "node:util";
import { EXIT, VERBS, type ExitCode, type Failure, type Output, type Refusal, type Verb } from "./contract.ts";
import { Failed, Refused } from "./errors.ts";
import * as verbs from "./verbs.ts";

const OPTIONS = {
  ttl: { type: "string" },
  human: { type: "boolean" },
  initiative: { type: "string" },
  branch: { type: "string" },
  base: { type: "string" },
} as const;

function seconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Failed("error", `--ttl must be a whole number of seconds, got "${value}"`);
  return n;
}

async function dispatch(verb: Verb, argv: string[]): Promise<Output> {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const cwd = process.cwd();
  const none = (): void => {
    if (positionals.length > 0) throw new Failed("error", `lanes ${verb} takes no ticket, got "${positionals.join(" ")}"`);
  };
  switch (verb) {
    case "capabilities":
      none();
      return verbs.capabilities();
    case "ready":
      none();
      return verbs.ready(cwd, { initiative: values.initiative });
    case "claim": {
      const [ticket, ...rest] = positionals;
      if (!ticket || rest.length > 0) throw new Failed("error", "usage: lanes claim <ticket> [--ttl <seconds>] [--human] [--initiative <folder>]");
      return verbs.claim(cwd, ticket, { ttl: seconds(values.ttl), human: values.human ?? false, initiative: values.initiative });
    }
    case "heartbeat":
      none();
      return verbs.heartbeat(cwd, { ttl: seconds(values.ttl) });
    case "release":
      none();
      return verbs.release(cwd);
    case "land":
      none();
      return verbs.land(cwd);
    case "status":
      none();
      return verbs.status(cwd);
    case "events":
      none();
      return verbs.events(cwd);
    case "gate":
      none();
      if (!values.branch) throw new Failed("error", "usage: lanes gate --branch <name> [--base <name>]");
      return verbs.gate(cwd, { branch: values.branch, base: values.base });
  }
}

async function main(argv: string[]): Promise<ExitCode> {
  const given = argv[0] ?? "";
  const say = (out: Output): void => {
    process.stdout.write(`${JSON.stringify(out)}\n`);
  };
  if (!(VERBS as readonly string[]).includes(given)) {
    const out: Failure = { ok: false, verb: given, reason: "unsupported", message: `lanes does not know the verb "${given}"` };
    say(out);
    return EXIT.unsupported;
  }
  const verb = given as Verb;
  try {
    say(await dispatch(verb, argv.slice(1)));
    return EXIT.ok;
  } catch (e) {
    if (e instanceof Refused) {
      const out: Refusal = {
        ok: false,
        verb,
        reason: e.reason,
        message: e.message,
        ...(e.holder ? { holder: e.holder } : {}),
        ...(e.checks ? { checks: e.checks } : {}),
      };
      say(out);
      return EXIT.refused;
    }
    const reason = e instanceof Failed ? e.reason : "error";
    const message = e instanceof Error ? e.message : String(e);
    say({ ok: false, verb, reason, message });
    return EXIT[reason];
  }
}

process.exitCode = await main(process.argv.slice(2));
