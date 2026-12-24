import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileConflict, FileRefused } from "../application/ports.js";
import { createFileStore } from "./file-store.js";

let base: string;
let root: string;
let originals: string;
let tick: number;
const now = () => new Date(Date.UTC(2026, 11, 24, 10, 0, 0) + tick++ * 1000);

async function writeOriginals(texts: { soul?: string; agents?: string; memory?: string } = {}) {
  for (const persona of ["wisp", "ultron"]) {
    await mkdir(path.join(originals, persona), { recursive: true });
    await writeFile(path.join(originals, persona, "SOUL.md"), texts.soul ?? `# ${persona}\n`);
  }
  await writeFile(path.join(originals, "AGENTS.md"), texts.agents ?? "# The commander\n");
  await writeFile(path.join(originals, "MEMORY.md"), texts.memory ?? "# Memory\n");
}

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "commander-files-"));
  root = path.join(base, "commander");
  originals = path.join(base, "originals");
  tick = 0;
  await writeOriginals();
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const store = () => createFileStore({ root, originals, now });
const onDisk = (relative: string) => readFile(path.join(root, ...relative.split("/")), "utf8");

describe("the commander's files", () => {
  it("keeps saves in their order when the clock stands still or steps back", async () => {
    let clock = Date.UTC(2026, 11, 24, 10, 0, 0);
    const files = createFileStore({ root, originals, now: () => new Date(clock) });
    const first = await files.write("memory", "# Memory\n- Tea.\n", (await files.read("memory")).hash, "editor");
    clock -= 60_000;
    const second = await files.write("memory", "# Memory\n- Coffee.\n", first.hash, "commander");
    expect(await files.read("memory")).toMatchObject({ content: "# Memory\n- Coffee.\n", hash: second.hash });
    const versions = await files.versions("memory");
    expect(versions.map((version) => version.source)).toEqual(["commander", "editor", "original"]);
    expect(new Set(versions.map((version) => version.savedAt)).size).toBe(3);
  });

  it("lays out the folder with the originals the first time", async () => {
    const files = await store().readAll();
    expect(files.folder).toBe(root);
    expect(files.files.map((file) => [file.id, file.path, file.isOriginal, file.updatedAt])).toEqual([
      ["soul-wisp", "wisp/SOUL.md", true, null],
      ["soul-ultron", "ultron/SOUL.md", true, null],
      ["agents", "AGENTS.md", true, null],
      ["memory", "MEMORY.md", true, null],
    ]);
    expect(await onDisk("ultron/SOUL.md")).toBe("# ultron\n");
    expect(await readdir(path.join(root, "work"))).toEqual([]);
    expect((await store().versions("agents")).map((version) => version.source)).toEqual(["original"]);
  });

  it("saves a change as a new version, and refuses one made on top of an older text", async () => {
    const files = store();
    const first = await files.read("memory");
    const saved = await files.write("memory", "# Memory\n- Tea at four.\n", first.hash, "editor");
    expect(saved).toMatchObject({ content: "# Memory\n- Tea at four.\n", isOriginal: false, updatedAt: "2026-12-24T10:00:01.000Z" });
    expect(await onDisk("MEMORY.md")).toBe("# Memory\n- Tea at four.\n");
    const stale = files.write("memory", "# Memory\n- Coffee.\n", first.hash, "editor");
    await expect(stale).rejects.toBeInstanceOf(FileConflict);
    await expect(stale).rejects.toMatchObject({ current: { content: "# Memory\n- Tea at four.\n", hash: saved.hash } });
    expect((await files.versions("memory")).map((version) => [version.source, version.bytes])).toEqual([["editor", 24], ["original", 9]]);
  });

  it("refuses blank and oversized content in words, and never deletes", async () => {
    const files = store();
    const current = await files.read("agents");
    await expect(files.write("agents", " \n\t", current.hash, "editor")).rejects.toThrow(new FileRefused("A file cannot be empty. Write something, or restore an earlier version."));
    await expect(files.write("agents", "x".repeat(129 * 1024), current.hash, "editor")).rejects.toBeInstanceOf(FileRefused);
    expect(await onDisk("AGENTS.md")).toBe("# The commander\n");
  });

  it("notices a change made in an editor, but not the line ends the editor added", async () => {
    const files = store();
    await files.read("soul-wisp");
    await writeFile(path.join(root, "wisp", "SOUL.md"), "\uFEFF# wisp\r\n");
    expect(await files.read("soul-wisp")).toMatchObject({ content: "# wisp\n", isOriginal: true });
    await writeFile(path.join(root, "wisp", "SOUL.md"), "# wisp\r\n- Dry wit.\r\n");
    const changed = await files.read("soul-wisp");
    expect(changed).toMatchObject({ content: "# wisp\n- Dry wit.\n", isOriginal: false });
    expect((await files.versions("soul-wisp")).map((version) => version.source)).toEqual(["disk", "original"]);
  });

  it("brings back a file that was deleted or emptied, from its last version", async () => {
    const files = store();
    const first = await files.read("memory");
    await files.write("memory", "# Memory\n- Keep this.\n", first.hash, "commander");
    await rm(path.join(root, "MEMORY.md"));
    expect((await files.read("memory")).content).toBe("# Memory\n- Keep this.\n");
    expect(await onDisk("MEMORY.md")).toBe("# Memory\n- Keep this.\n");
    await writeFile(path.join(root, "MEMORY.md"), "\r\n  \r\n");
    expect((await files.read("memory")).content).toBe("# Memory\n- Keep this.\n");
    // Without its history too, the original is what is left.
    await rm(root, { recursive: true });
    expect((await files.read("memory")).content).toBe("# Memory\n");
  });

  it("takes a new original when nobody ever changed the file, and leaves a changed one alone", async () => {
    await store().readAll();
    const files = store();
    const agents = await files.read("agents");
    await files.write("agents", "# Mine\n", agents.hash, "editor");
    await writeOriginals({ soul: "# A better soul\n", agents: "# Better instructions\n" });
    const later = store();
    expect(await later.read("soul-wisp")).toMatchObject({ content: "# A better soul\n", isOriginal: true, updatedAt: null });
    expect(await onDisk("wisp/SOUL.md")).toBe("# A better soul\n");
    expect(await later.read("agents")).toMatchObject({ content: "# Mine\n", isOriginal: false });
  });

  it("restores the original and any version it kept, and keeps the newest 200", async () => {
    const files = store();
    let current = await files.read("memory");
    for (let index = 1; index <= 201; index++) current = await files.write("memory", `# Memory\n- ${index}\n`, current.hash, "editor");
    const versions = await files.versions("memory");
    expect(versions).toHaveLength(200);
    expect(versions[0]!.source).toBe("editor");
    expect(versions.some((version) => version.source === "original")).toBe(false);
    expect(await files.readVersion("memory", versions[199]!.id)).toBe("# Memory\n- 2\n");
    expect(await files.readVersion("memory", "original")).toBe("# Memory\n");
    expect(await files.readVersion("memory", "../../MEMORY")).toBeNull();
  }, 60_000);
});
