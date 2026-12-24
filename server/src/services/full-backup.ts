import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FullBackupSettings } from "@paperclipai/shared";
import { badRequest } from "../errors.js";

// A full backup is a dated folder holding the latest database dump plus the
// instance files the database does not contain: uploaded files, secret keys,
// the commander's files and instance config. It runs at most once a day, after a database backup.

export const FULL_BACKUP_PREFIX = "paperclip-full-";
const PARTIAL_SUFFIX = ".partial";
const DAY_MS = 24 * 60 * 60 * 1000;

export type FullBackupSources = {
  instanceRoot: string;
  commanderDir: string;
  storageDir: string | null; // null when uploads are not on local disk
  secretsDir: string;
  configPath: string;
  envPath: string;
};

export type FullBackupResult = {
  backupPath: string;
  createdAt: string;
  contents: string[];
  sizeBytes: number;
  prunedCount: number;
};

type Logger = {
  info: (details: object, message: string) => void;
  warn: (details: object, message: string) => void;
};

export function resolveFullBackupDir(settings: FullBackupSettings, instanceRoot: string): string {
  const dir = settings.dir.trim();
  return dir ? path.resolve(dir) : path.join(instanceRoot, "data", "full-backups");
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

// Copying a folder into itself never finishes; refuse destinations inside
// the folders a full backup copies.
export function assertFullBackupDirAllowed(dir: string, sources: FullBackupSources): void {
  for (const source of [sources.storageDir, sources.secretsDir, sources.commanderDir]) {
    if (source && isInside(dir, source)) {
      throw badRequest(`The backup folder cannot be inside ${source}`);
    }
  }
}

function timestampName(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${FULL_BACKUP_PREFIX}${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

async function listFullBackups(dir: string): Promise<{ name: string; fullPath: string; mtimeMs: number; partial: boolean }[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const backups = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(FULL_BACKUP_PREFIX)) continue;
    const fullPath = path.join(dir, entry.name);
    const { mtimeMs } = await stat(fullPath);
    backups.push({ name: entry.name, fullPath, mtimeMs, partial: entry.name.endsWith(PARTIAL_SUFFIX) });
  }
  return backups.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function directorySize(target: string): Promise<number> {
  const info = await stat(target);
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const entry of await readdir(target)) total += await directorySize(path.join(target, entry));
  return total;
}

export async function isFullBackupDue(dir: string, now: Date): Promise<boolean> {
  const latest = (await listFullBackups(dir)).find(backup => !backup.partial);
  return !latest || now.getTime() - latest.mtimeMs >= DAY_MS;
}

// Deletes complete backups older than the retention window (always keeping
// the newest one) and leftovers of interrupted runs.
export async function pruneFullBackups(dir: string, retentionDays: number, now: Date): Promise<number> {
  const backups = await listFullBackups(dir);
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  const newestComplete = backups.find(backup => !backup.partial);
  let pruned = 0;
  for (const backup of backups) {
    const expired = backup.partial ? now.getTime() - backup.mtimeMs > DAY_MS : backup.mtimeMs < cutoff;
    if (!expired || backup === newestComplete) continue;
    await rm(backup.fullPath, { recursive: true, force: true });
    pruned += 1;
  }
  return pruned;
}

export async function runFullBackup(options: {
  settings: FullBackupSettings;
  sources: FullBackupSources;
  databaseBackupFile: string;
  now?: Date;
}): Promise<FullBackupResult> {
  const now = options.now ?? new Date();
  const { sources } = options;
  const dir = resolveFullBackupDir(options.settings, sources.instanceRoot);
  assertFullBackupDirAllowed(dir, sources);
  await mkdir(dir, { recursive: true });

  const finalPath = path.join(dir, timestampName(now));
  const workPath = `${finalPath}${PARTIAL_SUFFIX}`;
  await rm(workPath, { recursive: true, force: true });
  await mkdir(workPath, { recursive: true });

  try {
    const contents: string[] = [];
    await mkdir(path.join(workPath, "database"));
    await copyFile(options.databaseBackupFile, path.join(workPath, "database", path.basename(options.databaseBackupFile)));
    contents.push("database");

    if (sources.storageDir && existsSync(sources.storageDir)) {
      await cp(sources.storageDir, path.join(workPath, "storage"), { recursive: true });
      contents.push("storage");
    }
    if (existsSync(sources.secretsDir)) {
      await cp(sources.secretsDir, path.join(workPath, "secrets"), { recursive: true });
      contents.push("secrets");
    }
    if (existsSync(sources.commanderDir)) {
      // Without the engine's working folder, which holds nothing worth keeping.
      const work = path.join(sources.commanderDir, "work");
      await cp(sources.commanderDir, path.join(workPath, "commander"), { recursive: true, filter: (source) => source !== work });
      contents.push("commander");
    }
    for (const file of [sources.configPath, sources.envPath]) {
      if (existsSync(file)) {
        await copyFile(file, path.join(workPath, path.basename(file)));
        contents.push(path.basename(file));
      }
    }

    await writeFile(
      path.join(workPath, "manifest.json"),
      `${JSON.stringify({
        kind: "paperclip-full-backup",
        createdAt: now.toISOString(),
        instanceRoot: sources.instanceRoot,
        databaseBackup: path.basename(options.databaseBackupFile),
        contents,
        restore: "Stop the server, restore the database dump, then copy storage/, secrets/, commander/, config.json and .env back into the instance folder.",
      }, null, 2)}\n`,
    );
    await rename(workPath, finalPath);

    const prunedCount = await pruneFullBackups(dir, options.settings.retentionDays, now);
    return {
      backupPath: finalPath,
      createdAt: now.toISOString(),
      contents,
      sizeBytes: await directorySize(finalPath),
      prunedCount,
    };
  } catch (err) {
    await rm(workPath, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

// Runs after each database backup and makes a full backup once a day.
export function createFullBackupOwner(options: {
  getSettings: () => Promise<FullBackupSettings>;
  sources: FullBackupSources;
  logger: Logger;
}) {
  let inFlight = false;
  return async (databaseBackupFile: string, force = false): Promise<FullBackupResult | null> => {
    const settings = await options.getSettings();
    if (!force && !settings.enabled) return null;
    const dir = resolveFullBackupDir(settings, options.sources.instanceRoot);
    if (!force && !(await isFullBackupDue(dir, new Date()))) return null;
    if (inFlight) return null;
    inFlight = true;
    try {
      const result = await runFullBackup({ settings, sources: options.sources, databaseBackupFile });
      options.logger.info({ backupPath: result.backupPath, sizeBytes: result.sizeBytes, contents: result.contents, prunedCount: result.prunedCount }, "Full backup complete");
      return result;
    } catch (err) {
      options.logger.warn({ err, dir }, "Full backup failed");
      throw err;
    } finally {
      inFlight = false;
    }
  };
}
