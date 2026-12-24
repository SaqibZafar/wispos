import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FULL_BACKUP, type FullBackupSettings } from "@paperclipai/shared";
import {
  FULL_BACKUP_PREFIX,
  createFullBackupOwner,
  isFullBackupDue,
  pruneFullBackups,
  resolveFullBackupDir,
  runFullBackup,
  type FullBackupSources,
} from "../services/full-backup.js";
import { createFileStore } from "../modules/commander/adapters/file-store.js";

const DAY_MS = 24 * 60 * 60 * 1000;

let tmp: string;
let sources: FullBackupSources;
let dumpFile: string;

function makeBackupDir(dir: string, name: string, ageDays: number, now: Date) {
  const full = path.join(dir, name);
  mkdirSync(full, { recursive: true });
  const time = new Date(now.getTime() - ageDays * DAY_MS);
  utimesSync(full, time, time);
  return full;
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "full-backup-"));
  const instanceRoot = path.join(tmp, "instance");
  sources = {
    instanceRoot,
    commanderDir: path.join(instanceRoot, "commander"),
    storageDir: path.join(instanceRoot, "data", "storage"),
    secretsDir: path.join(instanceRoot, "secrets"),
    configPath: path.join(instanceRoot, "config.json"),
    envPath: path.join(instanceRoot, ".env"),
  };
  mkdirSync(path.join(sources.storageDir!, "company-1"), { recursive: true });
  writeFileSync(path.join(sources.storageDir!, "company-1", "upload.txt"), "attachment");
  mkdirSync(sources.secretsDir, { recursive: true });
  writeFileSync(path.join(sources.secretsDir, "master.key"), "key");
  writeFileSync(sources.configPath, "{}");
  mkdirSync(path.join(instanceRoot, "data", "backups"), { recursive: true });
  dumpFile = path.join(instanceRoot, "data", "backups", "paperclip-20261212-120000.sql.gz");
  writeFileSync(dumpFile, "dump");
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("runFullBackup", () => {
  it("copies the dump, uploads, secrets and config into one dated folder", async () => {
    const target = path.join(tmp, "external");
    const settings: FullBackupSettings = { enabled: true, dir: target, retentionDays: 14 };

    const result = await runFullBackup({ settings, sources, databaseBackupFile: dumpFile, now: new Date(2026, 11, 12, 9, 5, 7) });

    expect(path.basename(result.backupPath)).toBe(`${FULL_BACKUP_PREFIX}2026-12-12_09-05-07`);
    expect(result.contents).toEqual(["database", "storage", "secrets", "config.json"]);
    expect(readFileSync(path.join(result.backupPath, "database", path.basename(dumpFile)), "utf8")).toBe("dump");
    expect(readFileSync(path.join(result.backupPath, "storage", "company-1", "upload.txt"), "utf8")).toBe("attachment");
    expect(readFileSync(path.join(result.backupPath, "secrets", "master.key"), "utf8")).toBe("key");
    expect(JSON.parse(readFileSync(path.join(result.backupPath, "manifest.json"), "utf8")).kind).toBe("paperclip-full-backup");
    expect(result.sizeBytes).toBeGreaterThan(0);
    expect(readdirSync(target).some(name => name.endsWith(".partial"))).toBe(false);
  });

  it("keeps the commander's files and their history, but not its working folder, and a restore brings them back", async () => {
    const files = createFileStore({ root: sources.commanderDir, now: () => new Date(2026, 11, 12, 9, 0, 0) });
    const memory = await files.read("memory");
    await files.write("memory", "# Memory\n- Acme ships on Fridays.\n", memory.hash, "editor");
    writeFileSync(path.join(sources.commanderDir, "work", "scratch.txt"), "engine scratch");
    const target = path.join(tmp, "external");

    const result = await runFullBackup({ settings: { enabled: true, dir: target, retentionDays: 14 }, sources, databaseBackupFile: dumpFile });

    expect(result.contents).toEqual(["database", "storage", "secrets", "commander", "config.json"]);
    expect(existsSync(path.join(result.backupPath, "commander", "MEMORY.md"))).toBe(true);
    expect(existsSync(path.join(result.backupPath, "commander", "work"))).toBe(false);

    const restoredDir = path.join(tmp, "restored", "commander");
    await cp(path.join(result.backupPath, "commander"), restoredDir, { recursive: true });
    const restored = createFileStore({ root: restoredDir, now: () => new Date() });
    expect(await restored.readAll().then(({ files }) => files.map(({ id, content, hash }) => ({ id, content, hash }))))
      .toEqual(await files.readAll().then(({ files }) => files.map(({ id, content, hash }) => ({ id, content, hash }))));
    expect(await restored.versions("memory")).toEqual(await files.versions("memory"));
  });

  it("uses data/full-backups in the instance folder when no folder is set", () => {
    expect(resolveFullBackupDir(DEFAULT_FULL_BACKUP, sources.instanceRoot)).toBe(path.join(sources.instanceRoot, "data", "full-backups"));
  });

  it("refuses a backup folder inside the folders it copies", async () => {
    const settings: FullBackupSettings = { enabled: true, dir: path.join(sources.storageDir!, "backups"), retentionDays: 14 };
    await expect(runFullBackup({ settings, sources, databaseBackupFile: dumpFile })).rejects.toThrow(/cannot be inside/);
    expect(existsSync(settings.dir)).toBe(false);
  });

  it("leaves no partial folder behind when a copy fails", async () => {
    const target = path.join(tmp, "external");
    const settings: FullBackupSettings = { enabled: true, dir: target, retentionDays: 14 };
    await expect(runFullBackup({ settings, sources, databaseBackupFile: path.join(tmp, "missing.sql.gz") })).rejects.toThrow();
    expect(readdirSync(target)).toEqual([]);
  });
});

describe("pruneFullBackups", () => {
  it("removes backups past retention and stale partial folders but keeps the newest", async () => {
    const dir = path.join(tmp, "external");
    const now = new Date();
    makeBackupDir(dir, `${FULL_BACKUP_PREFIX}new`, 1, now);
    makeBackupDir(dir, `${FULL_BACKUP_PREFIX}old`, 20, now);
    makeBackupDir(dir, `${FULL_BACKUP_PREFIX}stale.partial`, 2, now);
    makeBackupDir(dir, "unrelated-folder", 90, now);

    expect(await pruneFullBackups(dir, 14, now)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([`${FULL_BACKUP_PREFIX}new`, "unrelated-folder"]);
  });

  it("keeps the only backup even when it is past retention", async () => {
    const dir = path.join(tmp, "external");
    const now = new Date();
    makeBackupDir(dir, `${FULL_BACKUP_PREFIX}only`, 60, now);
    expect(await pruneFullBackups(dir, 7, now)).toBe(0);
  });
});

describe("daily schedule", () => {
  it("is due with no backups or a day-old backup, not with a recent one", async () => {
    const dir = path.join(tmp, "external");
    const now = new Date();
    expect(await isFullBackupDue(dir, now)).toBe(true);
    makeBackupDir(dir, `${FULL_BACKUP_PREFIX}recent`, 0.5, now);
    expect(await isFullBackupDue(dir, now)).toBe(false);
  });

  it("only runs when enabled, unless forced", async () => {
    const logger = { info: () => {}, warn: () => {} };
    let settings: FullBackupSettings = { enabled: false, dir: path.join(tmp, "external"), retentionDays: 7 };
    const owner = createFullBackupOwner({ getSettings: async () => settings, sources, logger });

    expect(await owner(dumpFile)).toBeNull();
    expect((await owner(dumpFile, true))?.contents).toContain("database");

    settings = { ...settings, enabled: true };
    // A backup was just made, so the daily run is not due yet.
    expect(await owner(dumpFile)).toBeNull();
  });
});
