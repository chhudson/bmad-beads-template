/** Where this package's files are, and its version: the same from `src/` and from `dist/`. */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const ASSETS = fileURLToPath(new URL("../assets/", import.meta.url));

export const VERSION: string = (() => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string") throw new Error("bmad-lanes: package.json has no version");
  return pkg.version;
})();
