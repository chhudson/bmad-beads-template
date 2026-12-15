/**
 * Builds the BMAD project every test world starts from, once per BMAD version, under
 * node_modules/.cache. `npm test` runs it first (the `pretest` script).
 *
 * The first run needs the network: npx fetches bmad-method, and uv fetches tickets.py's one
 * dependency into its cache. The install is headless, as in spike 2: `bmad-method install` with
 * an explicit directory, then BMAD's own setup script with the default answers.
 */

import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { BMAD_ANSWERS, BMAD_PROJECT, BMAD_PROJECT_READY, BMAD_VERSION, TICKETS_PY } from "./paths.ts";
import { check } from "./proc.ts";

async function prepare(): Promise<void> {
  if (existsSync(BMAD_PROJECT_READY)) {
    console.log(`BMAD ${BMAD_VERSION} test project: cached at ${BMAD_PROJECT}`);
    return;
  }
  console.log(`BMAD ${BMAD_VERSION} test project: installing into ${BMAD_PROJECT}`);
  await rm(BMAD_PROJECT, { recursive: true, force: true });
  await mkdir(BMAD_PROJECT, { recursive: true });

  // `-d` always: without it the installer can pick another folder (BMAD issue 3064).
  await check(
    "npx",
    ["-y", `bmad-method@${BMAD_VERSION}`, "install", "-d", BMAD_PROJECT, "-m", "method", "-t", "claude-code", "-y"],
    { cwd: BMAD_PROJECT },
  );

  await mkdir(dirname(BMAD_ANSWERS), { recursive: true });
  await writeFile(
    BMAD_ANSWERS,
    '[modules.core-tools]\ndesign_system = ""\n\n[modules.method]\nrepo_topology = "monorepo"\n',
  );
  const skill = join(".claude", "skills", "bmad");
  await check(
    "uv",
    [
      "run",
      "--quiet",
      join(skill, "scripts", "setup.py"),
      "--project-root",
      ".",
      "--skill",
      skill,
      "--root",
      join(".claude", "skills"),
      "--module-answers",
      BMAD_ANSWERS,
    ],
    { cwd: BMAD_PROJECT },
  );

  if (!existsSync(join(BMAD_PROJECT, TICKETS_PY))) {
    throw new Error(`BMAD ${BMAD_VERSION} set up, but ${TICKETS_PY} is missing: the layout has changed`);
  }
  // Puts tickets.py's dependency in uv's cache, so test runs need no network.
  await check("uv", ["run", "--quiet", TICKETS_PY, "--help"], { cwd: BMAD_PROJECT });

  await writeFile(BMAD_PROJECT_READY, `${new Date().toISOString()}\n`);
  console.log(`BMAD ${BMAD_VERSION} test project: ready`);
}

await prepare();
