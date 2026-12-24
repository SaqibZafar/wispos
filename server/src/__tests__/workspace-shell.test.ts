import { describe, expect, it } from "vitest";
import { GIT_BASH_MISSING_MESSAGE, findGitBash, resolveWorkspaceShell, withPlatformGitConfig } from "../services/workspace-shell.js";

const existing = (...files: string[]) => {
  const known = new Set(files.map((file) => file.toLowerCase()));
  return (file: string) => known.has(file.toLowerCase());
};

describe("findGitBash", () => {
  it("prefers CLAUDE_CODE_GIT_BASH_PATH", () => {
    const configured = "D:\\Tools\\Git Portable\\bin\\bash.exe";
    expect(findGitBash(
      { CLAUDE_CODE_GIT_BASH_PATH: configured, Path: "C:\\Program Files\\Git\\cmd" },
      existing(configured, "C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\bash.exe"),
    )).toBe(configured);
  });

  it("finds the Git installation that owns git.exe on PATH", () => {
    const env = { Path: "C:\\Windows\\system32;\"E:\\My Apps\\Git\\cmd\";C:\\nodejs", ProgramFiles: "C:\\Program Files" };
    expect(findGitBash(env, existing(
      "E:\\My Apps\\Git\\cmd\\git.exe",
      "E:\\My Apps\\Git\\bin\\bash.exe",
      "C:\\Program Files\\Git\\bin\\bash.exe",
    ))).toBe("E:\\My Apps\\Git\\bin\\bash.exe");
    expect(findGitBash({ PATH: "E:\\Git\\mingw64\\bin" }, existing("E:\\Git\\mingw64\\bin\\git.exe", "E:\\Git\\bin\\bash.exe")))
      .toBe("E:\\Git\\bin\\bash.exe");
  });

  it("falls back to the usual install folders", () => {
    expect(findGitBash(
      { PATH: "C:\\Windows\\system32", LOCALAPPDATA: "C:\\Users\\A B\\AppData\\Local" },
      existing("C:\\Users\\A B\\AppData\\Local\\Programs\\Git\\bin\\bash.exe"),
    )).toBe("C:\\Users\\A B\\AppData\\Local\\Programs\\Git\\bin\\bash.exe");
  });

  it("uses the bin launcher, whose PATH puts Git's own bash before the WSL one", () => {
    expect(findGitBash(
      { CLAUDE_CODE_GIT_BASH_PATH: "C:\\Git\\usr\\bin\\bash.exe" },
      existing("C:\\Git\\usr\\bin\\bash.exe", "C:\\Git\\bin\\bash.exe"),
    )).toBe("C:\\Git\\bin\\bash.exe");
  });

  it("answers null without Git for Windows", () => {
    expect(findGitBash({ PATH: "C:\\Windows\\system32" }, existing())).toBeNull();
  });
});

describe("resolveWorkspaceShell", () => {
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  const windowsEnv = { ProgramFiles: "C:\\Program Files" };

  it("uses Git Bash on Windows when SHELL is unset", () => {
    expect(resolveWorkspaceShell("win32", windowsEnv, existing(gitBash))).toBe(gitBash);
  });

  it("does not hand a bare sh or bash to Windows, where bash is the WSL launcher", () => {
    expect(resolveWorkspaceShell("win32", { ...windowsEnv, SHELL: "bash" }, existing(gitBash))).toBe(gitBash);
    expect(resolveWorkspaceShell("win32", { ...windowsEnv, SHELL: "sh" }, existing(gitBash))).toBe(gitBash);
  });

  it("keeps an explicit Windows SHELL and replaces a Unix-style one that Windows cannot start", () => {
    const custom = "D:\\shells\\bash.exe";
    expect(resolveWorkspaceShell("win32", { ...windowsEnv, SHELL: custom }, existing(custom, gitBash))).toBe(custom);
    expect(resolveWorkspaceShell("win32", { ...windowsEnv, SHELL: "/usr/bin/bash" }, existing(gitBash))).toBe(gitBash);
  });

  it("says to install Git for Windows when Git Bash is missing", () => {
    expect(() => resolveWorkspaceShell("win32", { PATH: "C:\\Windows" }, existing())).toThrow(GIT_BASH_MISSING_MESSAGE);
    expect(GIT_BASH_MISSING_MESSAGE).toContain("Git for Windows");
    expect(GIT_BASH_MISSING_MESSAGE).not.toMatch(/WSL|Docker|Paperclip/);
  });

  it("keeps Linux and macOS unchanged", () => {
    expect(resolveWorkspaceShell("linux", {}, existing())).toBe("/bin/sh");
    expect(resolveWorkspaceShell("darwin", { SHELL: "zsh" }, existing())).toBe("zsh");
    expect(resolveWorkspaceShell("linux", { SHELL: "/missing/zsh" }, existing())).toBe("/bin/sh");
    expect(resolveWorkspaceShell("linux", { SHELL: "/bin/bash" }, existing("/bin/bash"))).toBe("/bin/bash");
  });
});

describe("withPlatformGitConfig", () => {
  it("lets Git on Windows work past 260-character paths", () => {
    expect(withPlatformGitConfig(["worktree", "add", "x"], "win32")).toEqual(["-c", "core.longpaths=true", "worktree", "add", "x"]);
  });

  it("leaves other platforms alone", () => {
    expect(withPlatformGitConfig(["clone", "a", "b"], "linux")).toEqual(["clone", "a", "b"]);
  });
});
