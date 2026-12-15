/**
 * `bmad-lanes remove-v0`, in a made-up v0.5 project: the mechanical half of UPGRADING.md's steps 2
 * and 3. Not in the conformance suite. `bd` is a fake on PATH, so neither beads nor the network
 * is needed. The case it was built from is the buxley rehearsal (spikes repository, spike 6).
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { knownV0Blobs } from "../src/remove-v0.ts";
import { REPO_ROOT } from "./support/paths.ts";
import { check, run } from "./support/proc.ts";

const TIMEOUT = { timeout: 60_000 };

/** v0's `_bmad/custom/bmad-retrospective.toml`, the one version v0 ever shipped. */
const V0_RETRO =
  "# bmad-beads bridge — override for /bmad-retrospective\n\n[workflow]\n\n" +
  'on_complete = "Run `uv run scripts/bmad_beads.py sync`. For each retrospective action item, create a bead: `bd create \\"<action>\\" -t chore -l retro,epic-<N> -a <owner>` so it shows in `bd ready` rather than only in sprint-status.yaml. Then `bd remember` the one or two lessons that should shape the next epic."\n';

const ARCHIVE = [
  { id: "p-1", title: "Story one", status: "closed", issue_type: "task", labels: ["story"] },
  { id: "p-2", title: "Story two", status: "open", issue_type: "task", labels: ["story"] },
  { id: "p-3", title: "Found while building", status: "open", issue_type: "task", labels: ["discovered"] },
  { id: "p-4", title: "Settled finding", status: "closed", issue_type: "task", labels: ["deferred"] },
  { id: "p-e", title: "An epic", status: "open", issue_type: "epic", labels: [] },
  { _type: "memory", key: "a-ruling", value: "We decided this." },
]
  .map((r) => JSON.stringify(r))
  .join("\n");

const AGENTS = `# Our agents

Use tabs.

---

# Agent operating protocol — BMAD × beads

v0's protocol.

<!-- BEGIN BEADS INTEGRATION -->
bd's own lines.
<!-- END BEADS INTEGRATION -->
`;

const CLAUDE = `# Project

@AGENTS.md

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:46cd31e7 -->
## Beads Issue Tracker
Run \`bd prime\`.
<!-- END BEADS INTEGRATION -->

## Our own rules
`;

const SETTINGS = {
  hooks: {
    SessionStart: [
      { hooks: [{ type: "command", command: "python3 tool.py SessionStart" }] },
      { matcher: "", hooks: [{ type: "command", command: "bd prime --hook-json" }] },
    ],
  },
  permissions: { allow: ["Bash(uv run scripts/bmad_beads.py status:*)", "Bash(bd ready:*)", "Bash(npm test)"] },
};

interface Project {
  root: string;
  env: NodeJS.ProcessEnv;
  bdLog: string;
  git(...args: string[]): Promise<string>;
  removeV0(...args: string[]): Promise<{ code: number | null; json: Record<string, unknown> & { message?: string }; stdout: string }>;
}

/** A v0.5 project as `bd init` and the template leave it, on a branch of its own. `bd` works unless `bdFails`. */
async function v0Project(t: TestContext, opts: { bdFails?: boolean } = {}): Promise<Project> {
  // The real path: git reports the repository by it, and macOS's tmpdir is under a symlink.
  const home = await realpath(await mkdtemp(join(tmpdir(), "remove-v0-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "proj");
  const bin = join(home, "bin");
  await mkdir(bin);
  const fixture = join(home, "fixture.jsonl");
  await writeFile(fixture, `${ARCHIVE}\n`);
  const bdLog = join(home, "bd.log");
  await writeFile(
    join(bin, "bd"),
    opts.bdFails
      ? `#!/bin/sh\necho "$*" >> "${bdLog}"\necho "Error: this database needs bd migrate schema first" >&2\nexit 1\n`
      : `#!/bin/sh\necho "$*" >> "${bdLog}"\nout=""\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done\ncp "${fixture}" "$out"\n`,
  );
  await chmod(join(bin, "bd"), 0o755);

  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|LANES_|GH_|GITHUB_)/.test(k)) env[k] = v;
  env["PATH"] = `${bin}:${process.env["PATH"] ?? ""}`;
  env["GIT_CONFIG_NOSYSTEM"] = "1";
  env["GIT_CONFIG_GLOBAL"] = join(home, "gitconfig");
  await writeFile(env["GIT_CONFIG_GLOBAL"], "[user]\n\tname = Test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n");

  const git = async (...args: string[]): Promise<string> => (await check("git", args, { cwd: root, env })).trim();
  await mkdir(root);
  await git("init", "-q");
  const files: Record<string, string> = {
    ".template-version": "v0.5.0\n",
    "scripts/bmad_beads.py": "# the bridge\n",
    "scripts/check-ours.py": "# the project's own script\n",
    ".beads/config.yaml": 'sync:\n  remote: "git+https://example.invalid/proj.git"\n',
    ".beads/hooks/pre-push": "#!/bin/sh\nbd hooks run pre-push\n",
    ".github/workflows/bmad-beads-bridge.yml": "name: bridge\n",
    "_bmad/custom/bmad-retrospective.toml": V0_RETRO,
    "_bmad/custom/bmad-build-auto.toml": '[workflow]\npersistent_facts = ["file:{project-root}/docs/kernel.md"]\non_complete = "Run `uv run scripts/bmad_beads.py sync`."\n',
    "AGENTS.md": AGENTS,
    "CLAUDE.md": CLAUDE,
    ".claude/settings.json": `${JSON.stringify(SETTINGS, null, 2)}\n`,
    "README.md": "# proj\n\n```bash\nuv run scripts/bmad_beads.py status\n```\n",
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await git("add", "-A");
  await git("commit", "-q", "-m", "a v0.5 project");
  // What stays untracked: bd's database and locks, and the updater's work folder.
  await mkdir(join(root, ".beads", "embeddeddolt"), { recursive: true });
  await writeFile(join(root, ".beads", "embeddeddolt", "db"), "issues\n");
  await writeFile(join(root, ".beads.gate.lock"), "");
  await mkdir(join(root, ".template-update", "20261203"), { recursive: true });
  await git("config", "core.hooksPath", join(root, ".beads", "hooks"));
  await git("switch", "-q", "-c", "chore/upgrade-to-bmad-lanes");

  return {
    root,
    env,
    bdLog,
    git,
    async removeV0(...args) {
      const r = await run(process.execPath, [join(REPO_ROOT, "src", "bmad-lanes.ts"), "remove-v0", ...args, "--json"], { cwd: root, env });
      try {
        return { code: r.code, json: JSON.parse(r.stdout) as Record<string, unknown>, stdout: r.stdout };
      } catch {
        throw new Error(`remove-v0 printed no JSON (exit ${r.code}): ${r.stdout} ${r.stderr}`);
      }
    },
  };
}

test("remove-v0: the fixture's retrospective override is the version v0 shipped", async () => {
  const known = await knownV0Blobs();
  const home = await mkdtemp(join(tmpdir(), "remove-v0-blob-"));
  try {
    await writeFile(join(home, "retro.toml"), V0_RETRO);
    const blob = (await check("git", ["hash-object", "--no-filters", join(home, "retro.toml")], { cwd: home })).trim();
    assert.deepEqual(known["_bmad/custom/bmad-retrospective.toml"], [blob]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("remove-v0: archives beads first, then takes v0 out and stages it, committing nothing", TIMEOUT, async (t) => {
  const p = await v0Project(t);
  const head = await p.git("rev-parse", "HEAD");
  const r = await p.removeV0();
  assert.equal(r.code, 0, r.stdout);

  // The archive, outside the repository, and what step 6 carries over.
  const archive = join(dirname(p.root), `${basename(p.root)}-beads-${new Date().toISOString().slice(0, 10)}.jsonl`);
  assert.deepEqual(r.json["archive"], { path: archive, made: true });
  assert.equal(await readFile(archive, "utf8"), `${ARCHIVE}\n`);
  assert.match(await readFile(p.bdLog, "utf8"), /^export --include-memories -o /);
  assert.deepEqual(r.json["openWork"], [{ id: "p-3", type: "task", labels: ["discovered"], title: "Found while building" }]);
  assert.deepEqual(r.json["memories"], ["a-ruling"]);

  // beads' hooks off; v0's machinery and the unedited override staged for removal; nothing committed.
  assert.equal((await run("git", ["config", "--get", "core.hooksPath"], { cwd: p.root, env: p.env })).code, 1);
  assert.equal(await p.git("rev-parse", "HEAD"), head);
  const staged = (await p.git("diff", "--cached", "--name-status")).split("\n").sort();
  assert.deepEqual(staged, [
    "D\t.beads/config.yaml",
    "D\t.beads/hooks/pre-push",
    "D\t.github/workflows/bmad-beads-bridge.yml",
    "D\t.template-version",
    "D\t_bmad/custom/bmad-retrospective.toml",
    "D\tscripts/bmad_beads.py",
  ]);
  for (const gone of [".beads", ".beads.gate.lock", ".template-update"]) assert.equal(existsSync(join(p.root, gone)), false, `${gone} is still there`);
  assert.equal(existsSync(join(p.root, "scripts/check-ours.py")), true);

  // bd's marked blocks and bd's Claude Code hook go; everything of the project's stays.
  const agents = await readFile(join(p.root, "AGENTS.md"), "utf8");
  assert.doesNotMatch(agents, /BEADS INTEGRATION|bd's own lines/);
  assert.match(agents, /Use tabs\./);
  const claude = await readFile(join(p.root, "CLAUDE.md"), "utf8");
  assert.equal(claude, "# Project\n\n@AGENTS.md\n\n## Our own rules\n");
  assert.deepEqual(JSON.parse(await readFile(join(p.root, ".claude/settings.json"), "utf8")), {
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "python3 tool.py SessionStart" }] }] },
    permissions: { allow: ["Bash(npm test)"] },
  });

  // Edited files are a person's: named, with what to do, never removed.
  const byHand = r.json["byHand"] as Array<{ path: string; detail: string }>;
  assert.equal(existsSync(join(p.root, "_bmad/custom/bmad-build-auto.toml")), true);
  assert.match(byHand.find((f) => f.path === "_bmad/custom/bmad-build-auto.toml")?.detail ?? "", /on_complete/);
  assert.match(byHand.find((f) => f.path === "AGENTS.md")?.detail ?? "", /from line 7/);
  assert.ok((r.json["mentions"] as string[]).some((m) => m.startsWith("README.md:")), JSON.stringify(r.json["mentions"]));
});

test("remove-v0: changes nothing when beads cannot be archived", TIMEOUT, async (t) => {
  const p = await v0Project(t, { bdFails: true });
  const r = await p.removeV0();
  assert.equal(r.code, 3, r.stdout);
  assert.match(r.json.message ?? "", /bd export exited 1: Error: this database needs bd migrate schema first/);
  assert.equal(await p.git("status", "--porcelain", "--untracked-files=no"), "");
  assert.equal(existsSync(join(p.root, ".beads", "embeddeddolt", "db")), true, "the database is untouched");
  assert.equal(await p.git("config", "--get", "core.hooksPath"), join(p.root, ".beads", "hooks"));
});

test("remove-v0: refuses on main, on a branch that pushes to main, and with uncommitted changes", TIMEOUT, async (t) => {
  const p = await v0Project(t);
  const origin = join(dirname(p.root), "origin.git");
  await check("git", ["init", "-q", "--bare", origin], { cwd: dirname(p.root), env: p.env });
  await p.git("remote", "add", "origin", origin);
  await p.git("push", "-q", "origin", "chore/upgrade-to-bmad-lanes:main");
  await p.git("fetch", "-q", "origin");

  await p.git("switch", "-q", "-c", "tracks-main", "--track", "origin/main");
  let r = await p.removeV0();
  assert.equal(r.code, 3);
  assert.match(r.json.message ?? "", /does not push to main.*--no-track.*tracks origin\/main/);

  await p.git("switch", "-q", "-C", "main", "origin/main");
  r = await p.removeV0();
  assert.equal(r.code, 3);
  assert.match(r.json.message ?? "", /\(main/);

  await p.git("switch", "-q", "chore/upgrade-to-bmad-lanes");
  await writeFile(join(p.root, "README.md"), "# changed\n");
  r = await p.removeV0();
  assert.equal(r.code, 3);
  assert.match(r.json.message ?? "", /uncommitted changes/);
  assert.equal(existsSync(p.bdLog), false, "bd never ran");
  assert.equal(existsSync(join(p.root, ".template-version")), true);
});

test("remove-v0: --dry-run says what would happen and changes nothing", TIMEOUT, async (t) => {
  const p = await v0Project(t);
  const r = await p.removeV0("--dry-run");
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json["dryRun"], true);
  const changes = r.json["changes"] as Array<{ path: string; action: string }>;
  assert.ok(changes.some((c) => c.path === "scripts/bmad_beads.py" && c.action === "remove"));
  assert.ok(changes.some((c) => c.path === ".beads" && c.action === "delete"));
  assert.ok(changes.some((c) => c.path === "core.hooksPath" && c.action === "unset"));
  assert.equal(existsSync(p.bdLog), false, "bd never ran");
  assert.equal(await p.git("status", "--porcelain", "--untracked-files=no"), "");
  assert.equal(existsSync(join(p.root, ".beads", "embeddeddolt", "db")), true);
  assert.equal(await p.git("config", "--get", "core.hooksPath"), join(p.root, ".beads", "hooks"));
});

test("remove-v0: uses an archive that is already there, and refuses one inside the repository", TIMEOUT, async (t) => {
  const p = await v0Project(t, { bdFails: true });
  const inside = await p.removeV0("--archive", "beads.jsonl");
  assert.equal(inside.code, 3);
  assert.match(inside.json.message ?? "", /outside the repository/);

  const mine = join(dirname(p.root), "kept.jsonl");
  await writeFile(mine, `${ARCHIVE}\n`);
  const r = await p.removeV0("--archive", mine);
  assert.equal(r.code, 0, r.stdout);
  assert.deepEqual(r.json["archive"], { path: mine, made: false });
  assert.equal(existsSync(p.bdLog), false, "bd never ran");
  assert.equal(existsSync(join(p.root, ".beads")), false);
});

test("remove-v0: assets/v0-files.json lists every version v0 shipped of each shared file", async (t) => {
  // Regenerates the list from v0's history when this checkout has it, and compares.
  const v0 = await run("git", ["rev-parse", "--verify", "-q", "origin/v0"], { cwd: REPO_ROOT });
  if (v0.code !== 0) {
    t.skip("no origin/v0 in this checkout");
    return;
  }
  const known = await knownV0Blobs();
  for (const [path, blobs] of Object.entries(known)) {
    const found = new Set<string>();
    for (const c of (await check("git", ["log", "--format=%H", "origin/v0", "--", path], { cwd: REPO_ROOT })).split("\n").filter(Boolean)) {
      const b = await run("git", ["rev-parse", `${c}:${path}`], { cwd: REPO_ROOT });
      if (b.code === 0) found.add(b.stdout.trim());
    }
    assert.deepEqual([...blobs].sort(), [...found].sort(), path);
  }
});
