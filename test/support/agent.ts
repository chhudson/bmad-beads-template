/**
 * An agent session, reduced to what coordination sees of it: claim a ticket, then renew the
 * claim on a timer until the process dies. Run by `Agent.start` in `world.ts`, in the lane's
 * directory, with LANES_CMD naming the command under test.
 *
 *   node agent.ts <ticket> <ttl seconds> <renew every ms>
 *
 * Prints one JSON line per call: {"event": "claim" | "renew" | "renew-failed", "result": ...}.
 */

import { lanes } from "./lanes.ts";
import { sleep } from "./proc.ts";

const [ticket, ttl, every] = process.argv.slice(2);
if (!ticket || !ttl || !every) {
  console.error("usage: node agent.ts <ticket> <ttl seconds> <renew every ms>");
  process.exit(1);
}

const say = (event: string, result: unknown): void => {
  process.stdout.write(`${JSON.stringify({ event, result })}\n`);
};

const claimed = await lanes(process.cwd(), process.env, ["claim", ticket, "--ttl", ttl]);
say("claim", claimed);
if (claimed.code !== 0) process.exit(1);

for (;;) {
  await sleep(Number(every));
  const renewed = await lanes(process.cwd(), process.env, ["heartbeat", "--ttl", ttl]);
  if (renewed.code !== 0) {
    say("renew-failed", renewed);
    process.exit(1);
  }
  say("renew", renewed);
}
