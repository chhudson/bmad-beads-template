/**
 * Where `bmad-lanes start` opens a lane's session (ADR 0007, "The terminal"). Each kind gets the
 * session as an argument list that starts with `env`, which sets the lane's variables on the
 * command line: tmux and Herdr give a new terminal their server's environment, not the caller's.
 *
 * The programs run here get the caller's environment without the variables a Claude session sets
 * for itself (`claudeSessionVar`). `/lanes:start` runs `start` inside a Claude session, and two
 * kinds would hand those on: `bg`, whose `claude` is started from here, and `tmux` when this call
 * starts its server, which copies the environment of the client that started it.
 */

import { firstLine, run, type RunResult } from "./proc.ts";

export const TERMINALS = ["herdr", "tmux", "iterm", "terminal", "bg", "none"] as const;
export type TerminalKind = (typeof TERMINALS)[number];

export function isTerminalKind(s: string): s is TerminalKind {
  return (TERMINALS as readonly string[]).includes(s);
}

export interface Session {
  /** `<lane> · ticket <ticket>`, or `<lane> · loop`: the session's name, and its Herdr tab's. */
  name: string;
  /** `<lane> · <ticket>`, or `<lane> · loop`: its tmux window's. */
  short: string;
  worktree: string;
  /** `env <variables> claude ...`. */
  argv: string[];
}

export interface Opened {
  kind: TerminalKind;
  /** Whether a terminal now runs the session. Never for `none`, which leaves that to the person. */
  opened: boolean;
  /** For a person: where the session is, or why it could not be opened. */
  detail: string;
}

/** A variable a Claude session sets in its own environment, a messaging token among them. */
export function claudeSessionVar(name: string): boolean {
  return /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT)$/.test(name) || name.startsWith("CLAUDE_CODE_");
}

export function launcherEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !claudeSessionVar(k)));
}

/** One word for sh: as it is when it is plainly safe, else in single quotes. */
export function shellQuote(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

export function shellLine(argv: readonly string[]): string {
  return argv.map(shellQuote).join(" ");
}

/** What a person types in a terminal to run the session. */
export function byHand(s: Session): string {
  return `cd ${shellQuote(s.worktree)} && ${shellLine(s.argv)}`;
}

function appleScriptString(s: string): string {
  return `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** iTerm2: a new tab of its front window, or a new window when none is open; the command is typed into its shell. */
function itermScript(line: string): string {
  return [
    'tell application "iTerm"',
    "  if (count of windows) is 0 then",
    "    set s to current session of (create window with default profile)",
    "  else",
    "    tell current window to set t to (create tab with default profile)",
    "    set s to current session of t",
    "  end if",
    `  tell s to write text ${appleScriptString(line)}`,
    "end tell",
  ].join("\n");
}

/** Terminal: `do script` with no tab given opens a new window (Terminal's scripting dictionary). */
function terminalScript(line: string): string {
  return `tell application "Terminal" to do script ${appleScriptString(line)}`;
}

async function launch(cmd: string, args: string[], cwd: string): Promise<RunResult | string> {
  try {
    return await run(cmd, args, { cwd, env: launcherEnv() });
  } catch {
    return `${cmd} is not on PATH`;
  }
}

function failure(kind: TerminalKind, r: RunResult | string): Opened {
  const why = typeof r === "string" ? r : `exited ${r.code}: ${firstLine(r.stderr) || firstLine(r.stdout) || "no message"}`;
  return { kind, opened: false, detail: why };
}

export async function openTerminal(kind: TerminalKind, s: Session): Promise<Opened> {
  const at = s.worktree;
  switch (kind) {
    case "none":
      return { kind, opened: false, detail: `run it yourself: ${byHand(s)}` };
    case "herdr": {
      const r = await launch("herdr-app", ["do", "tab.new", "--name", s.name, "--folder", at, "--argv", JSON.stringify(s.argv), "--focus", "false"], at);
      return typeof r !== "string" && r.code === 0 ? { kind, opened: true, detail: `Herdr tab "${s.name}"` } : failure(kind, r);
    }
    case "tmux": {
      const window = ["-c", at, "-n", s.short, ...s.argv];
      if (process.env["TMUX"]) {
        const r = await launch("tmux", ["new-window", ...window], at);
        return typeof r !== "string" && r.code === 0 ? { kind, opened: true, detail: `tmux window "${s.short}" in this tmux session` } : failure(kind, r);
      }
      const has = await launch("tmux", ["has-session", "-t", "=lanes"], at);
      if (typeof has === "string") return failure(kind, has);
      const r = await launch("tmux", has.code === 0 ? ["new-window", "-t", "=lanes:", ...window] : ["new-session", "-d", "-s", "lanes", ...window], at);
      return typeof r !== "string" && r.code === 0
        ? { kind, opened: true, detail: `tmux window "${s.short}" in the tmux session lanes; to watch it: tmux attach -t lanes` }
        : failure(kind, r);
    }
    case "iterm":
    case "terminal": {
      const script = kind === "iterm" ? itermScript(byHand(s)) : terminalScript(byHand(s));
      const r = await launch("osascript", ["-e", script], at);
      const where = kind === "iterm" ? "a new iTerm2 tab" : "a new Terminal window";
      if (typeof r !== "string" && r.code === 0) return { kind, opened: true, detail: where };
      // The first time, macOS asks whether the app the shell runs in (Herdr Core, say) may control
      // the terminal, and osascript waits for the answer. While that app's switch for it is off in
      // System Settings, osascript fails at once with -1743 (S3, measured 2026-12-17).
      if (typeof r !== "string" && /\(-1743\)/.test(r.stderr)) {
        const app = kind === "iterm" ? "iTerm" : "Terminal";
        return {
          kind,
          opened: false,
          detail: `macOS has not allowed the app this shell runs in to control ${app}. In System Settings › Privacy & Security › Automation, switch ${app} on under that app; osascript said: ${firstLine(r.stderr)}`,
        };
      }
      return failure(kind, r);
    }
    case "bg": {
      const [cmd, ...args] = s.argv as [string, ...string[]];
      const r = await launch(cmd, args, at);
      if (typeof r === "string" || r.code !== 0) return failure(kind, r);
      return { kind, opened: true, detail: `background session: ${r.stdout.trim() || "(claude --bg printed nothing)"}; open it with claude attach` };
    }
  }
}
