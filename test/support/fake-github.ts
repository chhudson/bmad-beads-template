/**
 * A stand-in for the few GitHub endpoints the host adapter calls, on 127.0.0.1, with every request
 * recorded. Shapes follow GitHub's docs (REST "Pulls" and "Rules", GraphQL
 * `markPullRequestReadyForReview`), cut down to the fields lanes reads. A ruleset read back has the
 * shape of lanes-todo's, read with `gh api` on 2026-12-17.
 */

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakePull {
  number: number;
  node_id: string;
  html_url: string;
  draft: boolean;
  state: "open" | "closed";
  title: string;
  body: string;
  head: { ref: string; repo: { full_name: string } };
  base: { ref: string };
}

export interface FakeRuleset {
  id: number;
  name: string;
  body: Record<string, unknown>;
}

export interface Seen {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: unknown;
}

export class FakeGitHub {
  readonly owner: string;
  readonly repo: string;
  readonly pulls: FakePull[] = [];
  readonly rulesets: FakeRuleset[] = [];
  readonly seen: Seen[] = [];
  /** Answer the next request matching `method path-prefix` with this status instead. */
  readonly failNext = new Map<string, number>();
  /** Run once before the next pull request list is answered: something happening meanwhile. */
  beforeNextList: (() => Promise<void>) | undefined;
  private server: Server | undefined;
  private port = 0;

  constructor(owner: string, repo: string) {
    this.owner = owner;
    this.repo = repo;
  }

  get api(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get graphql(): string {
    return `${this.api}/graphql`;
  }

  /** The environment that points lanes at this fake, as GitHub Actions would point it at GitHub. */
  env(token: string | null = "test-token"): Record<string, string> {
    return {
      LANES_HOST: "github",
      GITHUB_API_URL: this.api,
      GITHUB_GRAPHQL_URL: this.graphql,
      GITHUB_REPOSITORY: `${this.owner}/${this.repo}`,
      ...(token ? { GH_TOKEN: token } : {}),
    };
  }

  addPull(head: string, draft: boolean, from = `${this.owner}/${this.repo}`): FakePull {
    const n = this.pulls.length + 1;
    const p: FakePull = {
      number: n,
      node_id: `PR_node_${n}`,
      html_url: `https://github.example/${this.owner}/${this.repo}/pull/${n}`,
      draft,
      state: "open",
      title: `pull ${n}`,
      body: "",
      head: { ref: head, repo: { full_name: from } },
      base: { ref: "main" },
    };
    this.pulls.push(p);
    return p;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8").on("data", (d: string) => {
        raw += d;
      });
      req.on("end", () => {
        void (async () => {
          const url = new URL(req.url ?? "/", this.api);
          const body: unknown = raw ? JSON.parse(raw) : undefined;
          this.seen.push({ method: req.method ?? "", path: url.pathname, headers: req.headers, body });
          const hook = this.beforeNextList;
          if (hook && req.method === "GET" && url.pathname.endsWith("/pulls")) {
            this.beforeNextList = undefined;
            await hook();
          }
          const [status, out] = this.answer(req.method ?? "", url, body);
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(out));
        })();
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private answer(method: string, url: URL, body: unknown): [number, unknown] {
    for (const [key, status] of this.failNext) {
      const [m, prefix] = key.split(" ");
      if (m === method && prefix && url.pathname.startsWith(prefix)) {
        this.failNext.delete(key);
        return [status, { message: "the fake was told to fail" }];
      }
    }
    if (url.pathname === "/graphql" && method === "POST") return this.graphqlAnswer(body);
    const rulesets = `/repos/${this.owner}/${this.repo}/rulesets`;
    if (url.pathname === rulesets && method === "GET") return [200, this.rulesets.map((r) => ({ id: r.id, name: r.name }))];
    if (url.pathname === rulesets && method === "POST") {
      const b = body as Record<string, unknown>;
      if (typeof b["name"] !== "string" || b["enforcement"] === undefined) return [422, { message: "Validation Failed" }];
      const r: FakeRuleset = { id: 100 + this.rulesets.length, name: b["name"], body: b };
      this.rulesets.push(r);
      return [201, { id: r.id, name: r.name, _links: { html: { href: `https://github.example/${this.owner}/${this.repo}/rules/${r.id}` } } }];
    }
    const one = url.pathname.startsWith(`${rulesets}/`) ? this.rulesets.find((r) => `${rulesets}/${r.id}` === url.pathname) : undefined;
    if (one && method === "GET") {
      // "Get a repository ruleset": the whole ruleset, its rules with each check's integration_id.
      return [200, { ...one.body, id: one.id, name: one.name, source_type: "Repository", source: `${this.owner}/${this.repo}` }];
    }
    if (one && method === "PUT") {
      one.body = body as Record<string, unknown>;
      return [200, { id: one.id, name: one.name, _links: { html: { href: `https://github.example/${this.owner}/${this.repo}/rules/${one.id}` } } }];
    }
    const pulls = `/repos/${this.owner}/${this.repo}/pulls`;
    if (url.pathname === pulls && method === "GET") {
      const head = url.searchParams.get("head");
      const state = url.searchParams.get("state") ?? "open";
      return [200, this.pulls.filter((p) => (state === "all" || p.state === state) && (!head || `${this.owner}:${p.head.ref}` === head))];
    }
    if (url.pathname === pulls && method === "POST") {
      const b = body as { title?: string; head?: string; base?: string; body?: string; draft?: boolean };
      if (!b.title || !b.head || !b.base) return [422, { message: "Validation Failed" }];
      if (this.pulls.some((p) => p.state === "open" && p.head.ref === b.head)) {
        return [422, { message: `A pull request already exists for ${this.owner}:${b.head}.` }];
      }
      const p = this.addPull(b.head, b.draft === true);
      p.title = b.title;
      p.body = b.body ?? "";
      p.base = { ref: b.base };
      return [201, p];
    }
    return [404, { message: "Not Found" }];
  }

  private graphqlAnswer(body: unknown): [number, unknown] {
    const b = body as { query?: string; variables?: { id?: string } };
    if (b.query?.includes("markPullRequestReadyForReview")) {
      const p = this.pulls.find((x) => x.node_id === b.variables?.id);
      if (!p) return [200, { errors: [{ message: `Could not resolve to a node with the global id of '${b.variables?.id}'` }] }];
      p.draft = false;
      return [200, { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }];
    }
    return [200, { errors: [{ message: "the fake does not know this query" }] }];
  }
}
