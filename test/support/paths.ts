import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * The BMAD release every test world is built on: the one spike 2 measured. Set
 * LANES_TEST_BMAD_VERSION to run the suite against another, as the upstream canary will.
 */
export const BMAD_VERSION = process.env["LANES_TEST_BMAD_VERSION"] ?? "7.2.1";

const CACHE = join(REPO_ROOT, "node_modules", ".cache", "bmad-lanes-test");

/** A BMAD project, installed and set up once per version by `prepare.ts`. */
export const BMAD_PROJECT = join(CACHE, `bmad-${BMAD_VERSION}`);

/** Written last by `prepare.ts`, so a half-finished install is redone. Kept outside the project. */
export const BMAD_PROJECT_READY = `${BMAD_PROJECT}.ready`;

export const BMAD_ANSWERS = join(CACHE, "module-answers.toml");

/** BMAD's own readiness script, relative to a project root. */
export const TICKETS_PY = join("_bmad", "method", "scripts", "tickets.py");
