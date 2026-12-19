import { Failed } from "./errors.ts";
import { run, type RunResult } from "./proc.ts";

export interface GitOptions {
  env?: Record<string, string>;
  input?: string;
}

/** git in one working directory. */
export class Git {
  readonly cwd: string;

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  /**
   * Runs git in the C locale, whatever the person's own: lanes tells some failures apart by git's
   * words, such as a branch origin does not have, and git translates them (#108).
   */
  run(args: readonly string[], opts: GitOptions = {}): Promise<RunResult> {
    const env = { ...process.env, ...opts.env, LC_ALL: "C" };
    return run("git", args, { cwd: this.cwd, env, ...(opts.input === undefined ? {} : { input: opts.input }) });
  }

  /** Runs git and returns its trimmed stdout; a non-zero exit is a failure of the verb. */
  async out(args: readonly string[], opts: GitOptions = {}): Promise<string> {
    const r = await this.run(args, opts);
    if (r.code !== 0) {
      throw new Failed("error", `git ${args.join(" ")} exited ${r.code}: ${r.stderr.trim() || r.stdout.trim()}`);
    }
    return r.stdout.trim();
  }

  /** Whether git exits 0, for the commands that answer yes or no that way. */
  async test(args: readonly string[]): Promise<boolean> {
    return (await this.run(args)).code === 0;
  }
}
