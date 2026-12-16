/**
 * Runtime checks that a provider's JSON has the shapes `src/contract.ts` declares. The types
 * alone prove nothing about another provider's output, so the suite checks every success and
 * every refusal it sees against these.
 */

import { AssertionError } from "node:assert";
import { VERBS, type Verb } from "../../src/contract.ts";

/** `<user>@<host>/<worktree name>` (ADR 0001). */
export const LANE_ID = /^[^@\s/]+@[^/\s]+\/[^/\s]+$/;

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function fail(path: string, want: string, got: unknown): never {
  throw new AssertionError({ message: `contract shape: ${path} should be ${want}, got ${JSON.stringify(got)}` });
}

function obj(x: unknown, path: string): Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) fail(path, "an object", x);
  return x as Record<string, unknown>;
}

function str(x: unknown, path: string): string {
  if (typeof x !== "string" || x === "") fail(path, "a non-empty string", x);
  return x;
}

function int(x: unknown, path: string, min: number): number {
  if (typeof x !== "number" || !Number.isInteger(x) || x < min) fail(path, `an integer >= ${min}`, x);
  return x;
}

function bool(x: unknown, path: string): boolean {
  if (typeof x !== "boolean") fail(path, "a boolean", x);
  return x;
}

function iso(x: unknown, path: string): void {
  if (typeof x !== "string" || !ISO_UTC.test(x)) fail(path, "an ISO 8601 UTC time", x);
}

function oneOf(x: unknown, path: string, values: readonly string[]): void {
  if (typeof x !== "string" || !values.includes(x)) fail(path, `one of ${values.join(", ")}`, x);
}

function arr(x: unknown, path: string, item: (y: unknown, p: string) => void): void {
  if (!Array.isArray(x)) fail(path, "an array", x);
  x.forEach((y, i) => item(y, `${path}[${i}]`));
}

function laneId(x: unknown, path: string): void {
  if (typeof x !== "string" || !LANE_ID.test(x)) fail(path, "a lane id <user>@<host>/<worktree>", x);
}

export function checkTicketRef(x: unknown, path: string): void {
  const o = obj(x, path);
  str(o["initiative"], `${path}.initiative`);
  str(o["ticket"], `${path}.ticket`);
}

export function checkTicket(x: unknown, path: string): void {
  checkTicketRef(x, path);
  const o = obj(x, path);
  str(o["title"], `${path}.title`);
  str(o["epic"], `${path}.epic`);
  bool(o["hitl"], `${path}.hitl`);
  bool(o["plan_checkpoint"], `${path}.plan_checkpoint`);
  bool(o["done_checkpoint"], `${path}.done_checkpoint`);
}

export function checkClaim(x: unknown, path: string): void {
  checkTicketRef(x, path);
  const o = obj(x, path);
  laneId(o["lane"], `${path}.lane`);
  oneOf(o["state"], `${path}.state`, ["held", "landing", "expired", "landed"]);
  int(o["generation"], `${path}.generation`, 1);
  if (o["expires"] !== null) iso(o["expires"], `${path}.expires`);
  str(o["branch"], `${path}.branch`);
  bool(o["human"], `${path}.human`);
}

function checkEvent(x: unknown, path: string): void {
  checkTicketRef(x, path);
  const o = obj(x, path);
  iso(o["at"], `${path}.at`);
  oneOf(o["kind"], `${path}.kind`, ["claim", "renew", "takeover", "release", "land"]);
  laneId(o["lane"], `${path}.lane`);
  int(o["generation"], `${path}.generation`, 1);
  if (o["kind"] === "takeover") laneId(o["from"], `${path}.from`);
}

function checkGateCheck(x: unknown, path: string): void {
  const o = obj(x, path);
  oneOf(o["name"], `${path}.name`, ["claim-held", "prerequisites-landed", "status-built", "up-to-date"]);
  bool(o["ok"], `${path}.ok`);
  if (typeof o["detail"] !== "string") fail(`${path}.detail`, "a string", o["detail"]);
}

/** Checks a successful output of `verb` against the contract. */
export function checkOutput(verb: Verb, x: unknown): void {
  const o = obj(x, verb);
  switch (verb) {
    case "capabilities":
      int(o["contract"], "capabilities.contract", 1);
      str(o["provider"], "capabilities.provider");
      arr(o["verbs"], "capabilities.verbs", (v, p) => oneOf(v, p, VERBS));
      return;
    case "ready":
      str(o["initiative"], "ready.initiative");
      str(o["main"], "ready.main");
      arr(o["ready"], "ready.ready", checkTicket);
      arr(o["claimed"], "ready.claimed", (y, p) => {
        checkTicket(y, p);
        checkClaim(obj(y, p)["claim"], `${p}.claim`);
      });
      arr(o["blocked"], "ready.blocked", (y, p) => {
        checkTicket(y, p);
        arr(obj(y, p)["waiting_on"], `${p}.waiting_on`, str);
      });
      return;
    case "claim": {
      checkClaim(o["claim"], "claim.claim");
      const lane = obj(o["lane"], "claim.lane");
      laneId(lane["id"], "claim.lane.id");
      const port = int(lane["port"], "claim.lane.port", 1024);
      if (port > 65535) fail("claim.lane.port", "a port <= 65535", port);
      if (o["takeover"] !== null) {
        const t = obj(o["takeover"], "claim.takeover");
        laneId(t["from"], "claim.takeover.from");
        int(t["generation"], "claim.takeover.generation", 1);
      }
      return;
    }
    case "heartbeat": {
      checkClaim(o["claim"], "heartbeat.claim");
      bool(o["renewed"], "heartbeat.renewed");
      const lane = obj(o["lane"], "heartbeat.lane");
      laneId(lane["id"], "heartbeat.lane.id");
      const port = int(lane["port"], "heartbeat.lane.port", 1024);
      if (port > 65535) fail("heartbeat.lane.port", "a port <= 65535", port);
      return;
    }
    case "release":
      checkTicketRef(o["released"], "release.released");
      int(obj(o["released"], "release.released")["generation"], "release.released.generation", 1);
      return;
    case "land": {
      checkClaim(o["claim"], "land.claim");
      str(o["head"], "land.head");
      const host = obj(o["host"], "land.host");
      str(host["adapter"], "land.host.adapter");
      arr(host["operations"], "land.host.operations", (y, p) => {
        const op = obj(y, p);
        str(op["name"], `${p}.name`);
        bool(op["ok"], `${p}.ok`);
      });
      return;
    }
    case "status":
      arr(o["claims"], "status.claims", checkClaim);
      return;
    case "events":
      arr(o["events"], "events.events", checkEvent);
      return;
    case "gate":
      if (o["ticket"] !== null) checkTicketRef(o["ticket"], "gate.ticket");
      arr(o["checks"], "gate.checks", checkGateCheck);
      return;
  }
}

/** Checks a refusal (exit 3) against the contract. */
export function checkRefusal(x: unknown): void {
  const o = obj(x, "refusal");
  oneOf(o["verb"], "refusal.verb", VERBS);
  oneOf(o["reason"], "refusal.reason", ["held", "not-ready", "lost", "no-claim", "needs-human", "gate", "behind"]);
  if (typeof o["message"] !== "string") fail("refusal.message", "a string", o["message"]);
  if (o["reason"] === "held") checkClaim(o["holder"], "refusal.holder");
  if (o["reason"] === "gate") arr(o["checks"], "refusal.checks", checkGateCheck);
}
