import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ifGitFails, withServerGit } from "./server-git.js";
import { withServerGitNetwork } from "./server-git-network.js";

const run = promisify(execFile);
let root: string;
let repository: string;
let worktree: string;
let outside: string;

const git = (...args: string[]) => run("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-C", repository, ...args]);
const server = (...args: string[]) => withServerGit({ args, cwd: repository }, (prepared, env) => run("git", prepared, { cwd: repository, env }));

describe.skipIf(process.platform !== "win32")("Git commands of the server on Windows", () => {
  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "server-git-win-")));
    repository = path.join(root, "repo");
    worktree = path.join(root, "tree");
    outside = path.join(root, "shared-modules");
    await fs.mkdir(repository);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "keep.txt"), "keep");
    await git("init", "-q", "-b", "main");
    await fs.writeFile(path.join(repository, "a.txt"), "one\n");
    await fs.writeFile(path.join(repository, ".gitignore"), "node_modules\n");
    await git("add", ".");
    await git("commit", "-qm", "one");
    await git("worktree", "add", "-q", "-b", "task", worktree);
    await fs.mkdir(path.join(worktree, "node_modules"));
    await fs.symlink(outside, path.join(worktree, "node_modules", "pkg"), "junction");
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it.each([["--force"], []])("removing a worktree keeps the files a junction in it points at %s", async (...options) => {
    await server("worktree", "remove", ...options, worktree);

    await expect(fs.access(worktree)).rejects.toThrow();
    expect(await fs.readdir(outside)).toEqual(["keep.txt"]);
  });

  it("puts the junctions back when Git refuses to remove the worktree", async () => {
    await fs.writeFile(path.join(worktree, "a.txt"), "changed\n");

    await expect(server("worktree", "remove", worktree)).rejects.toThrow(/modified or untracked/);

    expect(await fs.readdir(path.join(worktree, "node_modules", "pkg"))).toEqual(["keep.txt"]);
  });

  it("names a working folder that is too long before Git starts, and never takes it for an answer", async () => {
    const cwd = path.join(root, ...Array.from({ length: 10 }, () => "abcdefghijklmnopqrstuvwxyz"));
    const start = vi.fn(async () => "started");
    await expect(withServerGit({ args: ["status"], cwd }, start).catch(ifGitFails(() => "not a repository"))).rejects.toThrow("cannot start a program");
    await expect(withServerGitNetwork({ args: ["fetch"], cwd }, start)).rejects.toThrow("cannot start a program");
    expect(start).not.toHaveBeenCalled();
  });
});
