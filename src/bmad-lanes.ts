#!/usr/bin/env node
/**
 * `bmad-lanes`: sets a project up for lanes. Run as `npx bmad-lanes <command>` at the root of a
 * BMAD 7 project's git checkout.
 *
 *   install   write the files bmad-lanes owns: the ticket-gate workflow, `.lanes/lanes`, and a
 *             section of AGENTS.md
 *   update    the same, for a project that has it already
 *   protect   on GitHub, require pull requests and the ticket gate on main
 *   lane      a new lane: a worktree of this clone in .lanes/worktrees/<name>
 *
 * Exit 0 done, 1 error, 3 refused (nothing written). `--json` prints one JSON object instead.
 */

import { parseArgs } from "node:util";
import { EXIT } from "./contract.ts";
import { Failed } from "./errors.ts";
import { install, InstallRefused, type InstallResult } from "./install.ts";
import { VERSION } from "./package-info.ts";
import { protect } from "./protect.ts";
import { newLane } from "./worktree.ts";

const HELP = `bmad-lanes ${VERSION}: parallel lanes for a BMAD 7 project

usage: npx bmad-lanes <command> [options]

  install [--dry-run] [--force]   write the files bmad-lanes owns into this repository
  update  [--dry-run] [--force]   the same, for a repository that has them already
  protect [--require-check <name>]...
                                  on GitHub, require pull requests and the ticket gate on
                                  main; add your own checks, such as your tests
  lane <name> [--initiative <folder>]
                                  a new lane: a worktree of this clone in
                                  .lanes/worktrees/<name>, at a fresh origin/main

  --force     replace owned files that were edited by hand or not written by bmad-lanes
  --dry-run   say what would change, and write nothing
  --json      print one JSON object
  --version   print the version
`;

function printInstall(r: InstallResult): void {
  const width = Math.max(...r.changes.map((c) => c.action.length));
  console.log(`bmad-lanes ${r.version}${r.dryRun ? " (dry run: nothing written)" : ""} in ${r.root}`);
  for (const c of r.changes) console.log(`  ${c.action.padEnd(width)}  ${c.path}  ${c.detail}`);
  for (const n of r.notes) console.log(`note: ${n}`);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      force: { type: "boolean" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
      "require-check": { type: "string", multiple: true },
      initiative: { type: "string" },
      version: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const json = values.json ?? false;
  const say = (out: unknown, text: () => void): void => {
    if (json) process.stdout.write(`${JSON.stringify(out)}\n`);
    else text();
  };
  if (values.version) {
    say({ ok: true, version: VERSION }, () => console.log(VERSION));
    return EXIT.ok;
  }
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    process.stdout.write(HELP);
    return command || values.help ? EXIT.ok : EXIT.error;
  }
  const takes = command === "lane" ? 1 : 0;
  if (rest.length !== takes) {
    throw new Failed("error", takes ? `usage: bmad-lanes lane <name>` : `bmad-lanes ${command} takes no arguments, got "${rest.join(" ")}"`);
  }

  switch (command) {
    case "install":
    case "update": {
      try {
        const r = await install(process.cwd(), { mode: command, force: values.force ?? false, dryRun: values["dry-run"] ?? false });
        say(r, () => printInstall(r));
        return EXIT.ok;
      } catch (e) {
        if (!(e instanceof InstallRefused)) throw e;
        say({ ...e.result, message: e.message }, () => {
          printInstall(e.result);
          console.log(e.message);
        });
        return EXIT.refused;
      }
    }
    case "protect": {
      const r = await protect(process.cwd(), { checks: values["require-check"] ?? [] });
      say(r, () => {
        console.log(`main requires: pull requests, and the checks ${r.checks.map((c) => `"${c}"`).join(", ")} on an up-to-date branch`);
        for (const op of r.operations) console.log(`  ${op.name}  ${op.detail}`);
      });
      return EXIT.ok;
    }
    case "lane": {
      const r = await newLane(process.cwd(), rest[0] ?? "", { initiative: values.initiative });
      say(r, () => {
        console.log(`lane ${r.lane} at ${r.path}, detached at origin/main ${r.main.slice(0, 12)}`);
        console.log(`  initiative: ${r.initiative ?? "(none; see the note)"}`);
        for (const h of r.hook) console.log(`  ${h.action}  ${h.path}  ${h.detail}`);
        for (const n of r.notes) console.log(`note: ${n}`);
        console.log(`next: cd ${r.path} && .lanes/lanes ready`);
      });
      return EXIT.ok;
    }
    default:
      throw new Failed("error", `bmad-lanes has no command "${command}"; see bmad-lanes --help`);
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify({ ok: false, message })}\n`);
  else console.error(`bmad-lanes: ${message}`);
  process.exitCode = EXIT.error;
}
