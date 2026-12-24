import { existsSync } from "node:fs";
import path from "node:path";

type FileExists = (file: string) => boolean;

export const GIT_BASH_MISSING_MESSAGE =
  "Workspace commands on Windows need Git Bash, which comes with Git for Windows. Install Git for Windows from https://git-scm.com/download/win, then try again.";

const win = path.win32;

/** A copied Windows environment keeps the key's own case (`Path`, `ProgramFiles`). */
function readEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key]?.trim() || undefined;
}

// `<root>\usr\bin\bash.exe` leaves Windows' PATH first, so a nested `bash` reaches
// the WSL launcher; `<root>\bin\bash.exe` puts Git's /usr/bin first.
function preferLauncher(bash: string, exists: FileExists): string {
  const usrBin = win.dirname(bash);
  if (win.basename(usrBin).toLowerCase() !== "bin" || win.basename(win.dirname(usrBin)).toLowerCase() !== "usr") return bash;
  const launcher = win.join(win.dirname(win.dirname(usrBin)), "bin", win.basename(bash));
  return exists(launcher) ? launcher : bash;
}

export function findGitBash(env: NodeJS.ProcessEnv, exists: FileExists = existsSync): string | null {
  const candidates: string[] = [];
  const configured = readEnv(env, "CLAUDE_CODE_GIT_BASH_PATH");
  if (configured) candidates.push(configured);
  for (const entry of (readEnv(env, "PATH") ?? "").split(win.delimiter)) {
    const folder = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!folder || !exists(win.join(folder, "git.exe"))) continue;
    // git.exe lives in <root>\cmd, <root>\bin or <root>\mingw64\bin.
    let root = win.dirname(folder);
    if (/^mingw(32|64)$/i.test(win.basename(root))) root = win.dirname(root);
    candidates.push(win.join(root, "bin", "bash.exe"));
  }
  const localPrograms = readEnv(env, "LOCALAPPDATA");
  for (const base of [readEnv(env, "ProgramFiles"), readEnv(env, "ProgramW6432"), readEnv(env, "ProgramFiles(x86)"), localPrograms && win.join(localPrograms, "Programs")]) {
    if (base) candidates.push(win.join(base, "Git", "bin", "bash.exe"));
  }
  const found = candidates.find((candidate) => exists(candidate));
  return found ? preferLauncher(found, exists) : null;
}

export function resolveWorkspaceShell(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: FileExists = existsSync): string {
  const shell = env.SHELL?.trim();
  if (platform !== "win32") {
    if (!shell) return "/bin/sh";
    if (path.posix.isAbsolute(shell) && !exists(shell)) return "/bin/sh";
    return shell;
  }
  // A bare bash is the WSL launcher, and a Unix-style SHELL from a Git Bash
  // session is not a path Windows can start.
  if (shell && !/^(ba)?sh(\.exe)?$/i.test(shell) && !(win.isAbsolute(shell) && !exists(shell))) {
    return win.isAbsolute(shell) ? preferLauncher(shell, exists) : shell;
  }
  const gitBash = findGitBash(env, exists);
  if (!gitBash) throw new Error(GIT_BASH_MISSING_MESSAGE);
  return gitBash;
}

/** Worktree paths under the instance folder pass Windows' 260-character limit. */
export function withPlatformGitConfig(args: string[], platform: NodeJS.Platform): string[] {
  return platform === "win32" ? ["-c", "core.longpaths=true", ...args] : args;
}
