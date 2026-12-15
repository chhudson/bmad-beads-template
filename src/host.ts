/**
 * The host adapter: the six operations that touch the forge rather than git (ADR 0001). Only
 * `none` exists so far, for the hermetic suite and plain git remotes. The GitHub adapter comes
 * next in plan step 4; until then `land` reports its operations as not done instead of failing.
 */

import type { HostOperation } from "./contract.ts";
import { Failed } from "./errors.ts";

export interface HostAdapter {
  name: string;
  /** A lane asks to land: its pull request goes from draft to ready for review. */
  land(branch: string, head: string): Promise<HostOperation[]>;
}

export function hostAdapter(): HostAdapter {
  const name = process.env["LANES_HOST"] || "github";
  if (name === "none") return { name, land: async () => [] };
  if (name === "github") {
    return {
      name,
      land: async () => [{ name: "mark-ready", ok: false, detail: "the GitHub adapter is not built yet" }],
    };
  }
  throw new Failed("error", `unknown LANES_HOST "${name}": expected github or none`);
}
