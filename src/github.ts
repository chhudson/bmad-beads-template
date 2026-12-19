/**
 * The GitHub side of the host adapter: REST and GraphQL over Node's own fetch, no `gh` needed.
 *
 * Where to talk to: GITHUB_API_URL and GITHUB_GRAPHQL_URL (GitHub Actions sets both), else the
 * API of the host origin points at (api.github.com, or `<host>/api/v3` for GitHub Enterprise
 * Server). Which repository: GITHUB_REPOSITORY (`owner/repo`, also set by Actions), else origin's
 * URL. Which token, and which hosts it may go to: see `plan`.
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

export type Getter = (name: string) => string | undefined;

/** Where lanes would talk to, and with which token, decided without touching the network. */
export interface Plan {
  host: string;
  owner: string | undefined;
  repo: string | undefined;
  api: string;
  graphql: string;
  token: string | undefined;
  /** Whether `gh auth token --hostname <host>` may supply the token. */
  askGh: boolean;
  /** Set when lanes must refuse to send a token at all. */
  problem: string | undefined;
}

/** Hosts `gh` gives GH_TOKEN and GITHUB_TOKEN to (`gh help environment`); every other host is Enterprise Server. */
function dotcomFamily(host: string): boolean {
  return host === "github.com" || host === "github.localhost" || host.endsWith(".ghe.com");
}

/**
 * Where to talk to, and with which token. A token goes only where it belongs:
 *
 * - An API someone configured (GITHUB_API_URL or GITHUB_GRAPHQL_URL, as GitHub Actions sets them)
 *   gets the token given with it and never one from `gh`. Both URLs must name one host.
 * - github.com gets GH_TOKEN or GITHUB_TOKEN, as with `gh`.
 * - Any other host gets GH_ENTERPRISE_TOKEN only when GH_HOST names it, which is stricter than
 *   `gh`: a repository's origin alone cannot draw a token to a host the user did not name.
 * - Without such a token, `gh auth token --hostname <host>` may supply one `gh` stored for it.
 */
export function plan(originUrl: string, get: Getter): Plan {
  const remote = parseRemote(originUrl);
  const host = remote?.host ?? "github.com";
  const named = get("GITHUB_REPOSITORY")?.split("/");
  const base = { host, owner: named?.[0] ?? remote?.owner, repo: named?.[1] ?? remote?.repo };
  const apiSet = get("GITHUB_API_URL");
  const graphqlSet = get("GITHUB_GRAPHQL_URL");

  if (apiSet !== undefined || graphqlSet !== undefined) {
    const api = (apiSet ?? (host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`)).replace(/\/+$/, "");
    const graphql = graphqlSet ?? (host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`);
    let problem: string | undefined;
    try {
      if (new URL(api).host !== new URL(graphql).host) {
        problem = `GITHUB_API_URL (${api}) and GITHUB_GRAPHQL_URL (${graphql}) name different hosts; lanes sends one token to one host`;
      }
    } catch {
      problem = `GITHUB_API_URL or GITHUB_GRAPHQL_URL is not a URL (${api}, ${graphql})`;
    }
    const token = get("GH_TOKEN") ?? get("GITHUB_TOKEN") ?? get("GH_ENTERPRISE_TOKEN") ?? get("GITHUB_ENTERPRISE_TOKEN");
    return { ...base, api, graphql, token, askGh: false, problem };
  }

  if (host.endsWith(".ghe.com")) {
    return {
      ...base,
      api: "",
      graphql: "",
      token: undefined,
      askGh: false,
      problem: `${host} is on GHE.com: set GITHUB_API_URL and GITHUB_GRAPHQL_URL to its API, with GH_TOKEN`,
    };
  }

  if (dotcomFamily(host)) {
    const dotcom = host === "github.com";
    return {
      ...base,
      api: dotcom ? "https://api.github.com" : `https://${host}/api/v3`,
      graphql: dotcom ? "https://api.github.com/graphql" : `https://${host}/api/graphql`,
      token: get("GH_TOKEN") ?? get("GITHUB_TOKEN"),
      askGh: true,
      problem: undefined,
    };
  }

  const ghHost = get("GH_HOST")?.toLowerCase();
  return {
    ...base,
    api: `https://${host}/api/v3`,
    graphql: `https://${host}/api/graphql`,
    token: ghHost === host ? (get("GH_ENTERPRISE_TOKEN") ?? get("GITHUB_ENTERPRISE_TOKEN")) : undefined,
    askGh: true,
    problem: undefined,
  };
}

export async function connect(lane: Lane): Promise<GitHub> {
  const url = (await lane.git.run(["remote", "get-url", "origin"])).stdout.trim();
  const p = plan(url, env);
  if (p.problem) throw new Failed("error", p.problem);
  if (!p.owner || !p.repo) {
    throw new Failed("error", `cannot tell which GitHub repository origin is (${url || "no origin"}); set GITHUB_REPOSITORY=owner/repo`);
  }
  let token = p.token;
  if (!token && p.askGh) {
    try {
      const r = await run("gh", ["auth", "token", "--hostname", p.host], { cwd: lane.top });
      if (r.code === 0) token = r.stdout.trim() || undefined;
    } catch {
      // gh is not installed: the message below says what to do instead.
    }
  }
  if (!token) {
    const how = p.host === "github.com" ? "set GH_TOKEN" : `set GH_HOST=${p.host} and GH_ENTERPRISE_TOKEN`;
    throw new Failed("error", `no GitHub token for ${p.host}: ${how}, sign in with \`gh auth login\`, or set LANES_HOST=none to skip GitHub`);
  }
  return { api: p.api, graphql: p.graphql, owner: p.owner, repo: p.repo, token };
}

/** GitHub answered with an error status. The message keeps what GitHub said. */
export class GitHubError extends Failed {
  readonly status: number;

  constructor(status: number, message: string) {
    super("error", message);
    this.status = status;
  }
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
    throw new GitHubError(res.status, `GitHub ${method} ${new URL(url).pathname}: ${res.status} ${typeof said === "string" ? said : res.statusText}`);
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

/**
 * The head branch of every open pull request from this repository, page by page (100 a page, as
 * GitHub allows). A pull request from a fork is left out, even when its branch has the same name.
 */
export async function openPullBranches(gh: GitHub): Promise<Set<string>> {
  const self = `${gh.owner}/${gh.repo}`.toLowerCase();
  const branches = new Set<string>();
  for (let page = 1; page <= 50; page++) {
    const q = new URLSearchParams({ state: "open", per_page: "100", page: String(page) });
    const data = await call(gh, "GET", `${gh.api}/repos/${gh.owner}/${gh.repo}/pulls?${q}`);
    if (!Array.isArray(data)) throw new Failed("error", "GitHub's pull request list was not a list");
    for (const x of data) {
      const head = (x as { head?: { ref?: unknown; repo?: { full_name?: unknown } | null } } | null)?.head;
      const from = head?.repo?.full_name;
      if (typeof head?.ref === "string" && typeof from === "string" && from.toLowerCase() === self) branches.add(head.ref);
    }
    if (data.length < 100) return branches;
  }
  throw new Failed("error", "more than 5,000 open pull requests: lanes stopped reading them");
}

/** The GitHub Actions app (GET /apps/github-actions, checked 2026-12-15): what reports a workflow job's check. */
export const GITHUB_ACTIONS_APP_ID = 15368;

export interface RequiredCheck {
  context: string;
  /** The app whose check runs alone satisfy it. Unset: any source, a commit status posted by name included. */
  appId?: number;
  /**
   * Whether `appId` replaces the app the ruleset binds the check to now. Unset, a binding the
   * ruleset has stays as it is, so that a rerun keeps a binding the owner made in GitHub's settings.
   */
  rebind?: boolean;
}

/** What a ruleset for main requires (ADR 0001, "Landing and review"). */
export interface MainRules {
  /** The gate's check, and any the project adds, such as its tests. */
  checks: RequiredCheck[];
}

export const RULESET_NAME = "bmad-lanes: main";

/**
 * The apps each required check is bound to in a ruleset as GitHub returns it ("Get a repository
 * ruleset"), by check name. A check required without an app is left out.
 */
export function boundChecks(ruleset: unknown): Map<string, number[]> {
  const bound = new Map<string, number[]>();
  const rules = (ruleset as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) return bound;
  for (const rule of rules) {
    const r = rule as { type?: unknown; parameters?: { required_status_checks?: unknown } } | null;
    const checks = r?.type === "required_status_checks" ? r.parameters?.required_status_checks : undefined;
    if (!Array.isArray(checks)) continue;
    for (const check of checks) {
      const c = check as { context?: unknown; integration_id?: unknown } | null;
      const app = c?.integration_id;
      if (typeof c?.context !== "string" || typeof app !== "number" || !Number.isSafeInteger(app) || app <= 0) continue;
      const apps = bound.get(c.context) ?? [];
      if (!apps.includes(app)) apps.push(app);
      bound.set(c.context, apps);
    }
  }
  return bound;
}

/**
 * The names of the checks a ruleset as GitHub returns it requires, in its order, each once. A
 * rerun of `protect` keeps them all (#110).
 */
export function requiredContexts(ruleset: unknown): string[] {
  const names: string[] = [];
  const rules = (ruleset as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) return names;
  for (const rule of rules) {
    const r = rule as { type?: unknown; parameters?: { required_status_checks?: unknown } } | null;
    const checks = r?.type === "required_status_checks" ? r.parameters?.required_status_checks : undefined;
    if (!Array.isArray(checks)) continue;
    for (const check of checks) {
      const context = (check as { context?: unknown } | null)?.context;
      if (typeof context === "string" && context !== "" && !names.includes(context)) names.push(context);
    }
  }
  return names;
}

/**
 * The ruleset protecting main: pull requests required with no approvals (tier 1's honour system;
 * an author cannot approve their own), the checks passing on a branch that is up to date with
 * main (strict), main not deletable, and nobody, admins included, able to bypass it.
 *
 * `kept` holds the bindings the ruleset has now (`boundChecks`). A check bound there keeps its
 * apps, unless it is to be rebound; otherwise it is bound to its `appId`, if it has one.
 */
export function mainRuleset(rules: MainRules, kept: ReadonlyMap<string, readonly number[]> = new Map()): Record<string, unknown> {
  const required = rules.checks.flatMap((c) => {
    const apps = c.rebind ? [] : (kept.get(c.context) ?? []);
    if (apps.length > 0) return apps.map((app) => ({ context: c.context, integration_id: app }));
    return c.appId === undefined ? [{ context: c.context }] : [{ context: c.context, integration_id: c.appId }];
  });
  return {
    name: RULESET_NAME,
    target: "branch",
    enforcement: "active",
    bypass_actors: [],
    conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
    rules: [
      { type: "deletion" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false,
          // GitHub's default, named so that an update cannot drop it: one more approval for a
          // pull request Copilot opens without a person, which changes nothing at 0 approvals.
          require_extra_approval_for_unattributed_changes: true,
        },
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          required_status_checks: required,
        },
      },
    ],
  };
}

/**
 * Creates the main ruleset, or updates the one bmad-lanes made before. An update keeps every check
 * the ruleset requires, in its order, with the apps it is bound to (`mainRuleset`), and adds the
 * checks `rules` names that it lacks: a rerun never drops a required check (#110). Returns the
 * ruleset's web address and the names of the checks it now requires.
 */
export async function putMainRuleset(gh: GitHub, rules: MainRules): Promise<{ created: boolean; url: string; checks: string[] }> {
  const base = `${gh.api}/repos/${gh.owner}/${gh.repo}/rulesets`;
  const list = await call(gh, "GET", `${base}?includes_parents=false&per_page=100`);
  if (!Array.isArray(list)) throw new Failed("error", "GitHub's ruleset list was not a list");
  const mine = list.find((r) => (r as { name?: unknown } | null)?.name === RULESET_NAME) as { id?: unknown } | undefined;
  // The list does not carry a ruleset's rules: the ruleset itself does.
  const got: unknown = typeof mine?.id === "number" ? await call(gh, "GET", `${base}/${mine.id}`) : undefined;
  const named = new Map(rules.checks.map((c) => [c.context, c]));
  const had = requiredContexts(got);
  const checks = [
    ...had.map((context) => named.get(context) ?? { context }),
    ...rules.checks.filter((c) => !had.includes(c.context)),
  ];
  const body = mainRuleset({ checks }, boundChecks(got));
  const saved = (typeof mine?.id === "number"
    ? await call(gh, "PUT", `${base}/${mine.id}`, body)
    : await call(gh, "POST", base, body)) as { id?: unknown; _links?: { html?: { href?: unknown } | null } } | null;
  const href = saved?._links?.html?.href;
  const url = typeof href === "string" ? href : `${base}/${String(saved?.id ?? "?")}`;
  return { created: typeof mine?.id !== "number", url, checks: checks.map((c) => c.context) };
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
