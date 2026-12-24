import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMANDER_FILE_IDS,
  COMMANDER_FILE_MAX_BYTES,
  type CommanderFile,
  type CommanderFileId,
  type CommanderFileVersion,
  type CommanderFileVersionSource,
} from "@paperclipai/shared";
import { COMMANDER_FILE_PATHS, KEPT_VERSIONS, isBlank, normalizeText, parseVersionName, versionName } from "../domain/files.js";
import { FileConflict, FileRefused, type CommanderFileStore } from "../application/ports.js";
import { writeFileAtomically } from "./atomic-file.js";

/** The texts WispOS comes with. The build copies the folder next to the compiled server. */
export const COMMANDER_ORIGINALS_DIR = fileURLToPath(new URL("../../../onboarding-assets/commander/", import.meta.url));

const hashOf = (content: string) => createHash("sha256").update(content).digest("hex");

interface Version extends CommanderFileVersion {
  file: string;
}

/**
 * The souls, the instructions and the memory as plain files in `root`, so
 * that a person can open them in any editor. Every content they ever had is
 * kept in `history/`, the newest 200 of each file; the original can always be
 * restored. Reading notices what was changed on disk, and brings back a file
 * that was deleted or emptied. Nothing here deletes a file.
 */
export function createFileStore(options: { root: string; originals?: string; now: () => Date }): CommanderFileStore {
  const { root, now } = options;
  const originalsDir = options.originals ?? COMMANDER_ORIGINALS_DIR;
  const originals = new Map<CommanderFileId, string>();
  let work: Promise<unknown> = Promise.resolve();
  const serially = <T>(task: () => Promise<T>): Promise<T> => {
    const run = work.then(task, task);
    work = run.catch(() => undefined);
    return run;
  };

  const filePath = (id: CommanderFileId) => path.join(root, ...COMMANDER_FILE_PATHS[id].split("/"));
  const historyDir = (id: CommanderFileId) => path.join(root, "history", id);

  async function original(id: CommanderFileId): Promise<string> {
    let text = originals.get(id);
    if (text === undefined) {
      text = normalizeText(await readFile(path.join(originalsDir, ...COMMANDER_FILE_PATHS[id].split("/")), "utf8"));
      originals.set(id, text);
    }
    return text;
  }

  async function listVersions(id: CommanderFileId): Promise<Version[]> {
    const names = await readdir(historyDir(id)).catch(() => [] as string[]);
    const versions: Version[] = [];
    for (const name of names.filter((entry) => entry.endsWith(".md")).sort().reverse()) {
      const versionId = name.slice(0, -3);
      const parsed = parseVersionName(versionId);
      if (!parsed) continue;
      const file = path.join(historyDir(id), name);
      const bytes = (await stat(file).catch(() => null))?.size;
      if (bytes === undefined) continue;
      versions.push({ id: versionId, savedAt: parsed.savedAt.toISOString(), bytes, source: parsed.source, file });
    }
    return versions;
  }

  async function readOrNull(file: string): Promise<string | null> {
    try {
      return normalizeText(await readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async function addVersion(id: CommanderFileId, content: string, source: CommanderFileVersionSource, known: Version[]): Promise<Version[]> {
    await mkdir(historyDir(id), { recursive: true });
    // Names sort by time, and the newest decides what counts as a disk edit: two saves in one millisecond,
    // or a clock that stepped back, must still come out in the order they happened.
    const newest = known[0] ? Date.parse(known[0].savedAt) : -Infinity;
    const savedAt = new Date(Math.max(now().getTime(), newest + 1));
    const name = versionName(savedAt, source, randomBytes(3).toString("hex"));
    const file = path.join(historyDir(id), `${name}.md`);
    await writeFile(file, content, { flag: "wx" });
    const versions = [{ id: name, savedAt: savedAt.toISOString(), bytes: Buffer.byteLength(content), source, file }, ...known];
    for (const old of versions.splice(KEPT_VERSIONS)) await rm(old.file, { force: true });
    return versions;
  }

  function describe(id: CommanderFileId, content: string, versions: Version[], originalText: string): CommanderFile {
    const newest = versions[0];
    return {
      id,
      path: COMMANDER_FILE_PATHS[id],
      content,
      hash: hashOf(content),
      isOriginal: content === originalText,
      updatedAt: !newest || newest.source === "original" ? null : newest.savedAt,
    };
  }

  /** The file as it is, after the history has caught up with the disk. Call it serially. */
  async function sync(id: CommanderFileId): Promise<CommanderFile> {
    // The engine's working folder belongs to the layout, and an engine cannot start without it.
    await mkdir(path.join(root, "work"), { recursive: true });
    const originalText = await original(id);
    let versions = await listVersions(id);
    const recorded = versions[0] ? await readOrNull(versions[0].file) : null;
    const disk = await readOrNull(filePath(id));
    let content: string;
    if (recorded === null) {
      // The first look: what is on disk becomes the first version, or the original takes its place.
      const usable = disk !== null && !isBlank(disk);
      content = usable ? disk : originalText;
      if (!usable) await writeFileAtomically(filePath(id), content);
      versions = await addVersion(id, content, usable && content !== originalText ? "disk" : "original", versions);
    } else if (disk === null || isBlank(disk)) {
      content = recorded;
      await writeFileAtomically(filePath(id), content);
    } else if (disk !== recorded) {
      content = disk;
      versions = await addVersion(id, content, "disk", versions);
    } else content = recorded;
    // A new release brought a new original, and nobody ever changed the old one.
    if (versions[0]!.source === "original" && content !== originalText) {
      content = originalText;
      await writeFileAtomically(filePath(id), content);
      versions = await addVersion(id, content, "original", versions);
    }
    return describe(id, content, versions, originalText);
  }

  return {
    readAll: () => serially(async () => {
      const files: CommanderFile[] = [];
      for (const id of COMMANDER_FILE_IDS) files.push(await sync(id));
      return { folder: root, files };
    }),
    read: (id) => serially(() => sync(id)),
    write: (id, text, baseHash, source) => serially(async () => {
      const current = await sync(id);
      if (current.hash !== baseHash) throw new FileConflict(current);
      const content = normalizeText(text);
      if (isBlank(content)) throw new FileRefused("A file cannot be empty. Write something, or restore an earlier version.");
      if (Buffer.byteLength(content) > COMMANDER_FILE_MAX_BYTES) {
        throw new FileRefused(`A file can hold at most ${COMMANDER_FILE_MAX_BYTES / 1024} KB.`);
      }
      if (content === current.content) return current;
      await writeFileAtomically(filePath(id), content);
      const versions = await addVersion(id, content, source, await listVersions(id));
      return describe(id, content, versions, await original(id));
    }),
    versions: (id) => serially(async () => {
      await sync(id);
      return (await listVersions(id)).map(({ file: _file, ...version }) => version);
    }),
    readVersion: (id, version) => serially(async () => {
      if (version === "original") return original(id);
      if (!parseVersionName(version)) return null;
      return readOrNull(path.join(historyDir(id), `${version}.md`));
    }),
  };
}
