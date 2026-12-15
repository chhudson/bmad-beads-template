/**
 * `lanes`: the entry point. Not built yet (plan step 4 on #87).
 *
 * Until then this is the smallest provider the contract allows. It answers `capabilities` with
 * no verbs and refuses every other verb with exit 2, so the acceptance suite runs end to end and
 * fails on behaviour, not on a missing file.
 */

import { CONTRACT_VERSION, EXIT, type CapabilitiesOutput, type Failure } from "./contract.ts";

function main(argv: string[]): number {
  const verb = argv[0] ?? "";
  if (verb === "capabilities") {
    const out: CapabilitiesOutput = {
      ok: true,
      verb: "capabilities",
      contract: CONTRACT_VERSION,
      provider: "bmad-lanes",
      verbs: [],
    };
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return EXIT.ok;
  }
  const out: Failure = {
    ok: false,
    verb,
    reason: "unsupported",
    message: `lanes ${verb || "(no verb)"}: not implemented yet`,
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
  return EXIT.unsupported;
}

process.exitCode = main(process.argv.slice(2));
