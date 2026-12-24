import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const LOCKED = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Writes a whole file or nothing. On Windows the rename fails for a moment
 * while an editor or a virus scanner holds the file, so it tries again briefly.
 */
export async function writeFileAtomically(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, content, { flag: "wx" });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(temporary, file);
        return;
      } catch (error) {
        if (attempt >= 10 || !LOCKED.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
