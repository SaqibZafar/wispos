import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { linkSharedCodexAuth } from "./execute.js";

it("asks for Developer Mode instead of silently copying Codex's sign-in file when Windows refuses the link", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-acpx-auth-link-"));
  const symlink = vi.spyOn(fs, "symlink").mockRejectedValue(Object.assign(new Error("operation not permitted"), { code: "EPERM" }));
  try {
    const source = path.join(root, "source-auth.json");
    const target = path.join(root, "home", "auth.json");
    await fs.writeFile(source, "{}");
    await fs.mkdir(path.dirname(target));

    await expect(linkSharedCodexAuth(source, target, "win32")).rejects.toThrow("Turn on Developer Mode");
    await expect(fs.lstat(target)).rejects.toMatchObject({ code: "ENOENT" });

    // Elsewhere a file system without links keeps the copy it always had.
    await linkSharedCodexAuth(source, target, "linux");
    await expect(fs.readFile(target, "utf8")).resolves.toBe("{}");
  } finally {
    symlink.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  }
});
