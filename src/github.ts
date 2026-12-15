/**
 * The GitHub side of the host adapter: REST and GraphQL over Node's own fetch, no `gh` needed.
 *
 * Where to talk to: GITHUB_API_URL and GITHUB_GRAPHQL_URL (GitHub Actions sets both), else the
 * API of the host origin points at (api.github.com, or `<host>/api/v3` for GitHub Enterprise
 * Server). Which repository: GITHUB_REPOSITORY (`owner/repo`, also set by Actions), else origin's
 * URL. The token: GH_TOKEN, else GITHUB_TOKEN, else `gh auth token` for that host, which reads
 * the token `gh` keeps in the system keychain. `gh` is asked only when the API is the host's own,
 * so a token is never sent to an API URL someone configured.
 *
 * Marking a pull request ready for review exists only in GraphQL: the REST update endpoint can
 * change a pull request's title, body, state and base, not its draft flag.
 */

import { Failed } from "./errors.ts";
import type { Lane } from "./lane.ts";
import { run } from "./proc.ts";

const API_VERSION = "2022-11-28";

export interface Remote {
  host: string;
  owner: string;
  repo: string;
}

/** owner, repo and host from a GitHub remote URL: https, `git@host:owner/repo` or ssh://. */
export function parseRemote(url: string): Remote | undefined {
  const m =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url) ??
    /^(?:[^@/]+@)?([^/:]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!m?.[1] || !m[2] || !m[3]) return undefined;
  return { host: m[1].toLowerCase(), owner: m[2], repo: m[3] };
}

export interface GitHub {
  api: string;
  graphql: string;
  owner: string;
  repo: string;
  token: string;
}

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

export async function connect(lane: Lane): Promise<GitHub> {
  const url = (await lane.git.run(["remote", "get-url", "origin"])).stdout.trim();
  const remote = parseRemote(url);
  const host = remote?.host ?? "github.com";
  const named = env("GITHUB_REPOSITORY")?.split("/");
  const owner = named?.[0] ?? remote?.owner;
  const repo = named?.[1] ?? remote?.repo;
  if (!owner || !repo) {
    throw new Failed("error", `cannot tell which GitHub repository origin is (${url || "no origin"}); set GITHUB_REPOSITORY=owner/repo`);
  }
  const ownApi = host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`;
  const ownGraphql = host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`;
  const api = (env("GITHUB_API_URL") ?? ownApi).replace(/\/+$/, "");
  const graphql = env("GITHUB_GRAPHQL_URL") ?? ownGraphql;

  let token = env("GH_TOKEN") ?? env("GITHUB_TOKEN");
  if (!token && api === ownApi) {
    try {
      const r = await run("gh", ["auth", "token", "--hostname", host], { cwd: lane.top });
      if (r.code === 0) token = r.stdout.trim() || undefined;
    } catch {
      // gh is not installed: the message below says what to do instead.
    }
  }
  if (!token) {
    throw new Failed(
      "error",
      `no GitHub token for ${host}: set GH_TOKEN, sign in with \`gh auth login\`, or set LANES_HOST=none to skip GitHub`,
    );
  }
  return { api, graphql, owner, repo, token };
}

async function call(gh: GitHub, method: string, url: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${gh.token}`,
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "bmad-lanes",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (e) {
    throw new Failed("unreachable", `cannot reach GitHub at ${new URL(url).host}: ${(e as Error).message}`);
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const said = (data as { message?: unknown } | null)?.message;
    throw new Failed("error", `GitHub ${method} ${new URL(url).pathname}: ${res.status} ${typeof said === "string" ? said : res.statusText}`);
  }
  return data;
}

export interface PullRequest {
  number: number;
  nodeId: string;
  url: string;
  draft: boolean;
}

function pull(x: unknown): PullRequest {
  const o = (x ?? {}) as Record<string, unknown>;
  if (typeof o["number"] !== "number" || typeof o["node_id"] !== "string" || typeof o["html_url"] !== "string") {
    throw new Failed("error", `GitHub returned a pull request without number, node_id or html_url: ${JSON.stringify(x).slice(0, 200)}`);
  }
  return { number: o["number"], nodeId: o["node_id"], url: o["html_url"], draft: o["draft"] === true };
}

/** The open pull request from `branch`, if there is one. */
export async function findOpenPull(gh: GitHub, branch: string): Promise<PullRequest | undefined> {
  const q = new URLSearchParams({ state: "open", head: `${gh.owner}:${branch}`, per_page: "100" });
  const data = await call(gh, "GET", `${gh.api}/repos/${gh.owner}/${gh.repo}/pulls?${q}`);
  if (!Array.isArray(data)) throw new Failed("error", "GitHub's pull request list was not a list");
  const first = data[0];
  return first === undefined ? undefined : pull(first);
}

export async function openPull(
  gh: GitHub,
  args: { branch: string; base: string; title: string; body: string; draft: boolean },
): Promise<PullRequest> {
  return pull(
    await call(gh, "POST", `${gh.api}/repos/${gh.owner}/${gh.repo}/pulls`, {
      title: args.title,
      head: args.branch,
      base: args.base,
      body: args.body,
      draft: args.draft,
    }),
  );
}

export async function markReady(gh: GitHub, pr: PullRequest): Promise<void> {
  const query = "mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }";
  const data = (await call(gh, "POST", gh.graphql, { query, variables: { id: pr.nodeId } })) as {
    errors?: Array<{ message?: string }>;
    data?: { markPullRequestReadyForReview?: { pullRequest?: { isDraft?: boolean } } };
  } | null;
  if (data?.errors?.length) throw new Failed("error", `GitHub could not mark ${pr.url} ready: ${data.errors.map((e) => e.message).join("; ")}`);
  if (data?.data?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false) {
    throw new Failed("error", `GitHub did not confirm ${pr.url} is ready for review`);
  }
}
