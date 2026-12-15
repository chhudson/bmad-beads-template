/**
 * The GitHub host adapter (src/github.ts, src/host.ts), against a fake GitHub on 127.0.0.1.
 *
 * Not part of the conformance suite: these test this provider's GitHub side, which another
 * provider need not have. The test world strips GH_* and GITHUB_* from the environment, and
 * points lanes at the fake with GITHUB_API_URL, so nothing here can reach github.com.
 */

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { parseRemote, plan } from "../src/github.ts";
import { FakeGitHub } from "./support/fake-github.ts";
import { BRANCH, T } from "./support/fixture.ts";
import { expectFailure, expectOk } from "./support/lanes.ts";
import { claimOf } from "./support/views.ts";
import { World } from "./support/world.ts";

const TIMEOUT = { timeout: 120_000 };

test("github: a remote URL names the host, owner and repository", () => {
  const want = { host: "github.com", owner: "acme", repo: "shop" };
  assert.deepEqual(parseRemote("https://github.com/acme/shop.git"), want);
  assert.deepEqual(parseRemote("https://github.com/acme/shop"), want);
  assert.deepEqual(parseRemote("git@github.com:acme/shop.git"), want);
  assert.deepEqual(parseRemote("ssh://git@github.com/acme/shop.git"), want);
  assert.deepEqual(parseRemote("ssh://git@github.com:22/acme/shop"), want);
  assert.deepEqual(parseRemote("https://git.example.com/acme/shop.git"), { ...want, host: "git.example.com" });
  assert.equal(parseRemote("/tmp/world/origin.git"), undefined, "a local path is no GitHub remote");
});

/** An environment of only these variables. */
function vars(v: Record<string, string>): (name: string) => string | undefined {
  return (name) => v[name];
}

test("github: a github.com token goes only to github.com; gh's convention, as gh help environment gives it", () => {
  const dotcom = plan("git@github.com:acme/shop.git", vars({ GH_TOKEN: "dotcom-token" }));
  assert.equal(dotcom.api, "https://api.github.com");
  assert.equal(dotcom.token, "dotcom-token");

  const elsewhere = plan("git@code.example.com:acme/shop.git", vars({ GH_TOKEN: "dotcom-token", GITHUB_TOKEN: "dotcom-token" }));
  assert.equal(elsewhere.api, "https://code.example.com/api/v3");
  assert.equal(elsewhere.token, undefined, "a token for github.com is not sent to another host");
  assert.equal(elsewhere.askGh, true, "gh may still have a token it stored for that host");
});

test("github: an enterprise token goes only to the host GH_HOST names", () => {
  const ghes = "https://code.example.com/acme/shop.git";
  const named = plan(ghes, vars({ GH_HOST: "code.example.com", GH_ENTERPRISE_TOKEN: "ghes-token" }));
  assert.equal(named.token, "ghes-token");
  const other = plan(ghes, vars({ GH_HOST: "git.corp.example", GH_ENTERPRISE_TOKEN: "ghes-token" }));
  assert.equal(other.token, undefined, "origin cannot redirect an enterprise token to a host GH_HOST does not name");
  const unnamed = plan(ghes, vars({ GH_ENTERPRISE_TOKEN: "ghes-token" }));
  assert.equal(unnamed.token, undefined);
});

test("github: an API someone configured gets only a token given with it, never one from gh", () => {
  const actions = plan("https://github.com/acme/shop", vars({
    GITHUB_API_URL: "https://api.github.com",
    GITHUB_GRAPHQL_URL: "https://api.github.com/graphql",
    GITHUB_TOKEN: "actions-token",
  }));
  assert.equal(actions.token, "actions-token", "GitHub Actions sets the URLs and the token together");
  assert.equal(actions.askGh, false);

  const graphqlOnly = plan("https://github.com/acme/shop", vars({ GITHUB_GRAPHQL_URL: "https://graphql.example.net/graphql" }));
  assert.equal(graphqlOnly.askGh, false, "configuring either URL is configuring the API");

  const split = plan("https://github.com/acme/shop", vars({
    GITHUB_API_URL: "https://api.github.com",
    GITHUB_GRAPHQL_URL: "https://graphql.example.net/graphql",
    GH_TOKEN: "dotcom-token",
  }));
  assert.match(split.problem ?? "", /different hosts/, "one token is never sent to two hosts");
});

test("github: a ghe.com host needs its API named", () => {
  const p = plan("https://acme.ghe.com/acme/shop.git", vars({ GH_TOKEN: "token" }));
  assert.match(p.problem ?? "", /GITHUB_API_URL/);
});

async function world(t: TestContext, token: string | null = "test-token"): Promise<{ w: World; fake: FakeGitHub }> {
  const w = await World.create();
  const fake = new FakeGitHub("acme", "shop");
  await fake.start();
  t.after(async () => {
    await fake.stop();
    await w.dispose();
  });
  Object.assign(w.env, fake.env(token));
  return { w, fake };
}

test("github: land opens the lane's pull request, ready for review, and is safe to repeat", TIMEOUT, async (t) => {
  const { w, fake } = await world(t);
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });

  const landed = expectOk(await a.lanes("land"), "land");
  assert.equal(landed.host.adapter, "github");
  assert.deepEqual(landed.host.operations.map((o) => [o.name, o.ok]), [["open-pull-request", true]]);
  assert.equal(fake.pulls.length, 1);
  const pr = fake.pulls[0];
  assert.equal(pr?.head.ref, BRANCH[T.totals]);
  assert.equal(pr?.base.ref, "main");
  assert.equal(pr?.draft, false, "landing means ready for review");
  assert.match(pr?.title ?? "", /Cart totals/);
  assert.match(pr?.title ?? "", /2\.1/);

  const created = fake.seen.find((s) => s.method === "POST");
  assert.equal(created?.headers["authorization"], "Bearer test-token");
  assert.ok(created?.headers["x-github-api-version"], "the API version is pinned");

  const again = expectOk(await a.lanes("land"), "land");
  assert.deepEqual(again.host.operations.map((o) => [o.name, o.ok]), [["mark-ready", true]]);
  assert.equal(fake.pulls.length, 1, "landing again opens no second pull request");
  assert.equal(claimOf(expectOk(await a.lanes("status"), "status"), T.totals)?.state, "landing");
});

test("github: land marks the lane's draft pull request ready for review", TIMEOUT, async (t) => {
  const { w, fake } = await world(t);
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.badge), "claim");
  await a.build(T.badge, { "app/cart.ts": 'export const cartLabel = "Cart (badge)";\n' });
  const draft = fake.addPull(BRANCH[T.badge], true);

  const landed = expectOk(await a.lanes("land"), "land");
  assert.deepEqual(landed.host.operations.map((o) => [o.name, o.ok]), [["mark-ready", true]]);
  assert.equal(draft.draft, false);
  const mutation = fake.seen.find((s) => s.path === "/graphql");
  assert.equal((mutation?.body as { variables?: { id?: string } }).variables?.id, draft.node_id);
});

test("github: when GitHub refuses, land fails, the claim stays held, and landing again works", TIMEOUT, async (t) => {
  const { w, fake } = await world(t);
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });
  fake.failNext.set("POST /repos/acme/shop/pulls", 500);

  const refused = expectFailure(await a.lanes("land"), "error");
  assert.match(refused.message, /500/);
  assert.equal(claimOf(expectOk(await a.lanes("status"), "status"), T.totals)?.state, "held", "no pull request, so not landing");

  expectOk(await a.lanes("land"), "land");
  assert.equal(claimOf(expectOk(await a.lanes("status"), "status"), T.totals)?.state, "landing");
});

test("github: with no token, land says how to give one and sends nothing", TIMEOUT, async (t) => {
  const { w, fake } = await world(t, null);
  const a = await w.lane("agent-a");
  expectOk(await a.lanes("claim", T.totals), "claim");
  await a.build(T.totals, { "app/cart.ts": 'export const cartLabel = "Cart (totals)";\n' });

  const refused = expectFailure(await a.lanes("land"), "error");
  assert.match(refused.message, /GH_TOKEN/);
  assert.deepEqual(fake.seen, [], "no request reached the API, and `gh` was not asked for a token to send it");
  assert.equal(claimOf(expectOk(await a.lanes("status"), "status"), T.totals)?.state, "held");
});
