/**
 * Files out of the clone's git store, each object checked against its id on the way.
 *
 * git hands back what an object file holds without checking it against the id it is filed under:
 * `cat-file`, `show` and `archive` all returned swapped content (measured 2026-12-17); only `fsck`
 * notices. A lane writes the clone's object store, since its commits go there, so content lanes
 * extracts and then runs outside the sandbox (the BMAD install, whose `tickets.py` it runs) is read
 * here: from a commit id, through each tree, to each blob, every object hashed and compared with
 * its id before any of it is written. A mismatch stops the read, and nothing of it is used.
 *
 * A checked tree can still be one git would never write: in CI the gate extracts the plan folder
 * from a pull request's own branch, which anyone who can push makes. So no write leaves the folder
 * it extracts into. A tree that names an entry twice, compared as macOS compares names (case-folded
 * and normalized), is refused; a symlink may only point down from its own folder; and each file is created
 * with `wx`, which never follows a link already there (security review of 8c36dd9).
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { Failed } from "./errors.ts";
import type { Lane } from "./lane.ts";

type Algorithm = "sha1" | "sha256";

interface GitObject {
  type: string;
  content: Buffer;
}

interface Entry {
  mode: string;
  name: string;
  oid: string;
}

/** `git cat-file --batch` on `oids`, each object checked against its id. */
async function readObjects(lane: Lane, algo: Algorithm, oids: string[]): Promise<Map<string, GitObject>> {
  const objects = new Map<string, GitObject>();
  if (oids.length === 0) return objects;
  const out = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", ["cat-file", "--batch"], { cwd: lane.top, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      err += d;
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Failed("error", `git cat-file exited ${code}: ${err.trim()}`))));
    child.stdin.on("error", () => undefined);
    child.stdin.end(`${oids.join("\n")}\n`);
  });
  let at = 0;
  for (const oid of oids) {
    const nl = out.indexOf(0x0a, at);
    const [got, type, size] = out.subarray(at, nl < 0 ? out.length : nl).toString("utf8").split(" ");
    if (nl < 0 || got !== oid || type === undefined || size === undefined || type === "missing") {
      throw new Failed("error", `this clone's git store has no object ${oid}`);
    }
    const length = Number(size);
    const content = out.subarray(nl + 1, nl + 1 + length);
    at = nl + 1 + length + 1;
    const actual = createHash(algo).update(`${type} ${length}\0`).update(content).digest("hex");
    if (actual !== oid) {
      throw new Failed(
        "error",
        `object ${oid} in this clone's git store holds content that does not match its id (it hashes to ${actual}): something rewrote it, such as a lane's agent. Nothing of it was run. Check the store with git fsck`,
      );
    }
    objects.set(oid, { type, content });
  }
  return objects;
}

function entries(tree: Buffer, oidBytes: number, oid: string): Entry[] {
  const out: Entry[] = [];
  const seen = new Set<string>();
  let i = 0;
  while (i < tree.length) {
    const sp = tree.indexOf(0x20, i);
    const nul = sp < 0 ? -1 : tree.indexOf(0x00, sp);
    if (sp < 0 || nul < 0 || nul + 1 + oidBytes > tree.length) throw new Failed("error", `tree ${oid} is malformed`);
    const name = tree.subarray(sp + 1, nul).toString("utf8");
    if (name === "" || name === "." || name === ".." || name.includes("/")) throw new Failed("error", `tree ${oid} names an entry "${name}"`);
    const folded = name.normalize("NFC").toLowerCase();
    if (seen.has(folded)) throw new Failed("error", `tree ${oid} names "${name}" twice, as a case-insensitive file system compares names`);
    seen.add(folded);
    out.push({ mode: tree.subarray(i, sp).toString("utf8"), name, oid: tree.subarray(nul + 1, nul + 1 + oidBytes).toString("hex") });
    i = nul + 1 + oidBytes;
  }
  return out;
}

function one(objects: Map<string, GitObject>, oid: string, type: string): Buffer {
  const o = objects.get(oid);
  if (!o || o.type !== type) throw new Failed("error", `object ${oid} is not a ${type}`);
  return o.content;
}

/**
 * Writes `path` as it is at `commit` (a full id) into `dest`/`path`, every object on the way
 * checked. A folder is written with everything under it; a submodule becomes an empty folder, as
 * `git archive` makes it.
 */
export async function extractChecked(lane: Lane, commit: string, path: string, dest: string): Promise<void> {
  const algo: Algorithm = (await lane.git.out(["rev-parse", "--show-object-format"])) === "sha256" ? "sha256" : "sha1";
  const oidBytes = algo === "sha256" ? 32 : 20;
  if (!new RegExp(`^[0-9a-f]{${oidBytes * 2}}$`).test(commit)) throw new Failed("error", `"${commit}" is not a full commit id`);
  const head = one(await readObjects(lane, algo, [commit]), commit, "commit").toString("utf8");
  const root = /^tree ([0-9a-f]+)$/m.exec(head)?.[1];
  if (!root) throw new Failed("error", `commit ${commit} names no tree`);

  // Down to the entry `path` names.
  const parts = path.split("/").filter(Boolean);
  let at: Entry = { mode: "40000", name: "", oid: root };
  for (const part of parts) {
    if (at.mode !== "40000") throw new Failed("error", `${path} is not in ${commit}`);
    const found = entries(one(await readObjects(lane, algo, [at.oid]), at.oid, "tree"), oidBytes, at.oid).find((e) => e.name === part);
    if (!found) throw new Failed("error", `${path} is not in ${commit}`);
    at = found;
  }

  // Then everything under it, one batch per level of folders, and one for the files.
  const files: Array<{ entry: Entry; to: string }> = [];
  let level: Array<{ oid: string; to: string }> = [];
  if (at.mode === "40000") level.push({ oid: at.oid, to: join(dest, ...parts) });
  else files.push({ entry: at, to: join(dest, ...parts) });
  while (level.length > 0) {
    const trees = await readObjects(lane, algo, [...new Set(level.map((l) => l.oid))]);
    const next: typeof level = [];
    for (const { oid, to } of level) {
      await mkdir(to, { recursive: true });
      for (const e of entries(one(trees, oid, "tree"), oidBytes, oid)) {
        const into = join(to, e.name);
        if (e.mode === "40000") next.push({ oid: e.oid, to: into });
        else if (e.mode === "160000") await mkdir(into, { recursive: true });
        else files.push({ entry: e, to: into });
      }
    }
    level = next;
  }
  const blobs = await readObjects(lane, algo, [...new Set(files.map((f) => f.entry.oid))]);
  const top = resolve(dest);
  for (const { entry, to } of files) {
    const content = one(blobs, entry.oid, "blob");
    if (entry.mode === "120000") {
      // Down only: the kernel resolves a path link by link, so a ".." after another link can climb
      // past the snapshot though the path, read as text, stays in it (security review of 9947d6c).
      const target = content.toString("utf8");
      if (target === "" || isAbsolute(target) || target.split("/").includes("..")) {
        throw new Failed("error", `${relative(top, to)} in ${commit} is a symlink that points outside its folder, to ${target}: a snapshot's symlinks may only point down`);
      }
      await symlink(target, to);
    } else {
      await writeFile(to, content, { mode: entry.mode === "100755" ? 0o755 : 0o644, flag: "wx" });
    }
  }
}
