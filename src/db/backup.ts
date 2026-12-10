import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readKeys } from './StateDb';
import { BACKUP_RETENTION } from '../constants';
import { isPlanTierCompatible, isStarterTier } from '../shared/quotaRules';
import type { AccountStore } from '../accounts/AccountStore';
import type { Logger } from '../util/logger';
import type { AccountMeta, AccountQuotaSummary } from '../accounts/types';

export interface BackupInfo {
  id: string; // ISO timestamp string safe for filesystems, e.g. "2026-10-01T16-42-00-123Z"
  timestamp: number;
  path: string; // full directory path
  files: string[]; // filenames in backup
}

interface BackupMeta {
  id: string;
  timestamp: number;
  sourceDb: string;
  files: string[];
}

const BACKUP_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z(?:-[a-f\d-]+)?$/;
const LATEST_BACKUP = '.switchyard-latest-backup';
const BACKUP_FILES = ['state.vscdb', 'state.vscdb.backup', 'state.vscdb-wal', 'state.vscdb-shm'];

/**
 * Creates a timestamped backup of state.vscdb and any companion files (.backup, -wal, -shm).
 */
export async function createBackup(dbPath: string, backupRootDir?: string): Promise<BackupInfo> {
  const rootDir = backupRootDir || path.join(path.dirname(dbPath), 'backups');
  const now = new Date();
  const id = `${now.toISOString().replace(/:/g, '-')}-${randomUUID()}`;
  const targetDir = path.join(rootDir, id);

  fs.mkdirSync(targetDir, { recursive: true });

  const filesToCopy = [
    { source: dbPath, destName: 'state.vscdb' },
    { source: `${dbPath}.backup`, destName: 'state.vscdb.backup' },
    { source: `${dbPath}-wal`, destName: 'state.vscdb-wal' },
    { source: `${dbPath}-shm`, destName: 'state.vscdb-shm' },
  ];

  const copiedFiles: string[] = [];

  for (const item of filesToCopy) {
    if (fs.existsSync(item.source)) {
      const destPath = path.join(targetDir, item.destName);
      fs.copyFileSync(item.source, destPath);
      try {
        fs.chmodSync(destPath, 0o600);
      } catch {}
      copiedFiles.push(item.destName);
    }
  }
  if (!copiedFiles.includes('state.vscdb')) {
    throw new Error('The IDE database disappeared before it could be backed up.');
  }

  const meta: BackupMeta = {
    id,
    timestamp: now.getTime(),
    sourceDb: dbPath,
    files: copiedFiles,
  };

  const metaPath = path.join(targetDir, 'meta.json');
  // Pin this backup before publishing its metadata so startup pruning can protect it across restarts.
  const latestTemp = path.join(rootDir, `.${id}.tmp`);
  fs.writeFileSync(latestTemp, id, { mode: 0o600, flag: 'wx' });
  fs.renameSync(latestTemp, path.join(rootDir, LATEST_BACKUP));
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), { mode: 0o600 });

  return {
    id,
    timestamp: meta.timestamp,
    path: targetDir,
    files: copiedFiles,
  };
}

/**
 * Lists all backups in the backup root directory, sorted from newest to oldest.
 */
export async function listBackups(backupRootDir: string): Promise<BackupInfo[]> {
  if (!fs.existsSync(backupRootDir)) {
    return [];
  }

  const entries = fs.readdirSync(backupRootDir, { withFileTypes: true });
  const backups: BackupInfo[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const dirPath = path.join(backupRootDir, entry.name);
    const metaPath = path.join(dirPath, 'meta.json');

    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as BackupMeta;
        backups.push({
          id: meta.id,
          timestamp: meta.timestamp,
          path: dirPath,
          files: meta.files || [],
        });
        continue;
      } catch {}
    }

    const stat = fs.statSync(dirPath);
    const files = fs.readdirSync(dirPath).filter((f) => f !== 'meta.json');
    backups.push({
      id: entry.name,
      timestamp: stat.mtimeMs,
      path: dirPath,
      files,
    });
  }

  return backups.sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Restores a backup over the target database path.
 */
export async function restoreBackup(info: BackupInfo, targetDbPath: string): Promise<void> {
  if (!fs.lstatSync(path.join(info.path, 'state.vscdb'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('The backup database is missing.');
  }
  const targetDir = path.dirname(targetDbPath);
  fs.mkdirSync(targetDir, { recursive: true });

  const mapping: Record<string, string> = {
    'state.vscdb': targetDbPath,
    'state.vscdb.backup': `${targetDbPath}.backup`,
    'state.vscdb-wal': `${targetDbPath}-wal`,
    'state.vscdb-shm': `${targetDbPath}-shm`,
  };

  for (const file of BACKUP_FILES) {
    const srcFile = path.join(info.path, file);
    const destFile = mapping[file]!;
    if (file === 'state.vscdb' || fs.lstatSync(srcFile, { throwIfNoEntry: false })?.isFile()) {
      fs.copyFileSync(srcFile, destFile);
      try {
        fs.chmodSync(destFile, 0o600);
      } catch {}
    }
  }
}

/**
 * The `switchyard.backupRetention` value to use: a whole number from BACKUP_RETENTION.min to .max.
 * Fractions round down. Missing and nonnumeric values use the default.
 */
export function normalizeBackupRetention(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return BACKUP_RETENTION.default;
  const whole = Math.floor(value);
  return Math.max(BACKUP_RETENTION.min, Math.min(BACKUP_RETENTION.max, whole));
}

/**
 * Prunes verified Switchyard backups, counting the latest rollback copy first even after a
 * clock change. At least one complete backup is kept.
 * Returns array of deleted backup paths.
 */
export async function pruneBackups(
  backupRootDir: string,
  keep: number
): Promise<string[]> {
  if (!fs.existsSync(backupRootDir)) return [];
  const keepCount = normalizeBackupRetention(keep);
  const marker = path.join(backupRootDir, LATEST_BACKUP);
  const root = path.resolve(backupRootDir);
  // The restore picker accepts older or manually copied backups. Deletion requires a complete
  // Switchyard backup with matching metadata, a regular database and no extra user files.
  const candidates = fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || !BACKUP_ID.test(entry.name)) return [];
    const dir = path.join(root, entry.name);
    try {
      const files = fs.readdirSync(dir, { withFileTypes: true });
      if (files.some((file) => !file.isFile() || (file.name !== 'meta.json' && !BACKUP_FILES.includes(file.name)))) {
        return [];
      }
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as BackupMeta;
      const names = files.filter((file) => file.name !== 'meta.json').map((file) => file.name);
      if (
        meta.id === entry.name && Number.isFinite(meta.timestamp) &&
        Array.isArray(meta.files) && meta.files.includes('state.vscdb') &&
        meta.files.length === names.length && names.every((name) => meta.files.includes(name))
      ) {
        return [{ id: entry.name, timestamp: meta.timestamp, path: dir }];
      }
    } catch {
      // A partial or inaccessible backup is left for manual inspection.
    }
    return [];
  });

  const latestId = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : undefined;
  if (latestId !== undefined && (
    !BACKUP_ID.test(latestId) ||
    (!candidates.some((backup) => backup.id === latestId) && fs.existsSync(path.join(root, latestId)))
  )) return [];
  candidates.sort((a, b) => {
    return Number(b.id === latestId) - Number(a.id === latestId) || b.timestamp - a.timestamp;
  });
  const deleted: string[] = [];

  for (const backup of candidates.slice(keepCount)) {
    fs.rmSync(backup.path, { recursive: true, force: true });
    deleted.push(backup.path);
  }

  return deleted;
}

/**
 * Detects any accounts whose quota was accidentally contaminated or overwritten during an account switch
 * (e.g. a Pro account having a Starter quota, or a Starter account having a Pro quota).
 * Restores their authentic quota from the latest available backup in backupRootDir.
 */
export async function recoverCorruptedQuotas(
  store: AccountStore,
  backupRootDir: string,
  logger?: Logger
): Promise<boolean> {
  const accounts = await store.list();
  const corrupted = accounts.filter(
    (a) => a.plan && a.quota && !isPlanTierCompatible(a.plan, a.quota)
  );

  if (corrupted.length === 0) {
    return false;
  }

  const backups = await listBackups(backupRootDir);
  let anyRestored = false;

  for (const acc of corrupted) {
    let restored = false;
    for (const b of backups) {
      const backupDbPath = path.join(b.path, 'state.vscdb');
      if (!fs.existsSync(backupDbPath)) continue;
      try {
        const keys = await readKeys(backupDbPath, ['saurabhduhariya.ag-switchyard']);
        const raw = keys['saurabhduhariya.ag-switchyard'];
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        const backupAccounts: AccountMeta[] = parsed['switchyard.accounts'] || [];
        const match = backupAccounts.find((ba) => ba.id === acc.id);
        if (match?.quota && isPlanTierCompatible(acc.plan, match.quota)) {
          logger?.info(`Restoring authentic quota for ${acc.email} (${acc.plan}) from backup ${b.id}`);
          await store.updateQuota(acc.id, match.quota);
          restored = true;
          anyRestored = true;
          break;
        }
      } catch (err) {
        logger?.debug(`Failed to inspect backup ${b.id} for quota recovery:`, err);
      }
    }

    if (!restored && acc.quota) {
      if (isStarterTier(acc.plan)) {
        const cleanQuota: AccountQuotaSummary = {
          tierName: 'Antigravity Starter Quota',
          gemini: {
            name: 'Gemini',
            weekly: acc.quota.gemini?.weekly,
            weeklyRemaining: acc.quota.gemini?.weeklyRemaining,
            weeklyResetTime: acc.quota.gemini?.weeklyResetTime,
          },
          claudeGpt: {
            name: 'Claude + GPT',
            weekly: acc.quota.claudeGpt?.weekly,
            weeklyRemaining: acc.quota.claudeGpt?.weeklyRemaining,
            weeklyResetTime: acc.quota.claudeGpt?.weeklyResetTime,
          },
          updatedAt: acc.quota.updatedAt,
          source: acc.quota.source,
        };
        await store.updateQuota(acc.id, cleanQuota);
        anyRestored = true;
      } else {
        await store.updateQuota(acc.id, {
          ...acc.quota,
          tierName: `${acc.plan} Quota`,
        });
        anyRestored = true;
      }
    }
  }

  return anyRestored;
}
