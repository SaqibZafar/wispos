import { promises as fs } from "node:fs";
import path from "node:path";

const FOLDERS_AT_ONCE = 32;

type Junction = { link: string; target: string };

/** Junctions hold an absolute folder; relative links are symlinks, which Git removes safely itself. */
async function junctionAt(link: string): Promise<Junction | null> {
  const target = await fs.readlink(link);
  if (!path.isAbsolute(target)) return null;
  const pointsAt = await fs.stat(link).catch(() => null);
  return pointsAt && !pointsAt.isDirectory() ? null : { link, target };
}

async function unlinkJunctions(root: string, removed: Junction[]): Promise<void> {
  let folders = [root];
  while (folders.length > 0) {
    const next: string[] = [];
    for (let start = 0; start < folders.length; start += FOLDERS_AT_ONCE) {
      const found = await Promise.all(folders.slice(start, start + FOLDERS_AT_ONCE).map(async (folder) => ({
        folder, entries: await fs.readdir(folder, { withFileTypes: true }),
      })));
      for (const { folder, entries } of found) {
        for (const entry of entries) {
          const item = path.join(folder, entry.name);
          if (entry.isSymbolicLink()) {
            const junction = await junctionAt(item);
            if (!junction) continue;
            await fs.unlink(item);
            removed.push(junction);
          } else if (entry.isDirectory()) next.push(item);
        }
      }
    }
    folders = next;
  }
}

/**
 * Runs `git worktree remove` without the worktree's junctions. On Windows, Git
 * goes through a junction and deletes the files of the folder it points at, so
 * a linked node_modules outside the worktree would be emptied. The junctions
 * come back when Git leaves the worktree in place.
 */
export async function withWorktreeJunctionsUnlinked<T>(
  worktree: string,
  remove: () => Promise<T>,
  platform: NodeJS.Platform = process.platform,
): Promise<T> {
  if (platform !== "win32") return await remove();
  const root = await fs.realpath(worktree).catch(() => null);
  if (!root) return await remove();
  const removed: Junction[] = [];
  try {
    await unlinkJunctions(root, removed);
    return await remove();
  } finally {
    if (removed.length > 0 && await fs.lstat(root).catch(() => null)) {
      for (const { link, target } of removed) await fs.symlink(target, link, "junction").catch(() => {});
    }
  }
}
