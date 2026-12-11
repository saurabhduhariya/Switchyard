import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createBackup,
  listBackups,
  normalizeBackupRetention,
  pruneBackups,
  restoreBackup,
} from '../../src/db/backup';
import { readKeys } from '../../src/db/StateDb';
import { writeSyntheticDb } from '../fixtures/makeDb';

describe('db/backup', () => {
  let tempDir: string;
  let dbPath: string;
  let backupDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-backup-test-'));
    dbPath = path.join(tempDir, 'state.vscdb');
    backupDir = path.join(tempDir, 'backups');
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('creates a backup with companion files and meta.json', async () => {
    await writeSyntheticDb(dbPath, { 'test.key': 'val-backup' });
    fs.writeFileSync(`${dbPath}.backup`, 'fake backup data');
    fs.writeFileSync(`${dbPath}-wal`, 'fake wal data');

    const backup = await createBackup(dbPath, backupDir);

    expect(backup.id).toBeDefined();
    expect(fs.existsSync(backup.path)).toBe(true);
    expect(backup.files).toContain('state.vscdb');
    expect(backup.files).toContain('state.vscdb.backup');
    expect(backup.files).toContain('state.vscdb-wal');

    const metaFile = path.join(backup.path, 'meta.json');
    expect(fs.existsSync(metaFile)).toBe(true);
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    expect(meta.id).toBe(backup.id);
  });

  it('lists backups in newest-first order', async () => {
    await writeSyntheticDb(dbPath, { 'k': 'v' });

    const b1 = await createBackup(dbPath, backupDir);
    // Ensure distinct timestamps
    await new Promise((r) => setTimeout(r, 20));
    const b2 = await createBackup(dbPath, backupDir);

    const list = await listBackups(backupDir);
    expect(list.length).toBe(2);
    expect(list[0].id).toBe(b2.id);
    expect(list[1].id).toBe(b1.id);
  });

  it('passes exit criterion: Backup -> corrupt DB -> restore test passes', async () => {
    const originalData = {
      'user.email': 'valid-user@example.com',
      'user.token': 'very-important-session-token-xyz',
    };

    // 1. Create initial valid DB
    await writeSyntheticDb(dbPath, originalData);
    fs.writeFileSync(`${dbPath}.backup`, 'valid companion backup');

    // 2. Take backup
    const backup = await createBackup(dbPath, backupDir);
    expect(backup.files).toContain('state.vscdb');

    // 3. Corrupt the database by overwriting with garbage bytes
    fs.writeFileSync(dbPath, Buffer.from('CORRUPTED_GARBAGE_DATA_12345'));
    fs.writeFileSync(`${dbPath}.backup`, Buffer.from('CORRUPTED_BACKUP'));

    // Verify DB is indeed corrupted and cannot read keys properly
    let corrupted = false;
    try {
      const readCorrupted = await readKeys(dbPath, ['user.email']);
      if (!readCorrupted['user.email']) corrupted = true;
    } catch {
      corrupted = true;
    }
    expect(corrupted).toBe(true);

    // 4. Restore backup
    await restoreBackup(backup, dbPath);

    // 5. Verify restored database matches original data byte-for-byte
    const restoredData = await readKeys(dbPath, Object.keys(originalData));
    expect(restoredData).toEqual(originalData);

    const restoredBackupContent = fs.readFileSync(`${dbPath}.backup`, 'utf8');
    expect(restoredBackupContent).toBe('valid companion backup');
  });

  it('normalizes switchyard.backupRetention to a whole number from 1 to 20', () => {
    expect(normalizeBackupRetention(5)).toBe(5);
    expect(normalizeBackupRetention(1)).toBe(1);
    expect(normalizeBackupRetention(20)).toBe(20);
    expect(normalizeBackupRetention(0)).toBe(1);
    expect(normalizeBackupRetention(-3)).toBe(1);
    expect(normalizeBackupRetention(999)).toBe(20);
    expect(normalizeBackupRetention(3.9)).toBe(3);
    expect(normalizeBackupRetention(undefined)).toBe(5);
    expect(normalizeBackupRetention('2')).toBe(5);
    expect(normalizeBackupRetention(Number.NaN)).toBe(5);
    expect(normalizeBackupRetention(Number.POSITIVE_INFINITY)).toBe(5);
  });

  it('keeps the latest rollback copy across pruning runs and skips unrelated or incomplete data', async () => {
    await writeSyntheticDb(dbPath, { k: 'v' });
    const old = await createBackup(dbPath, backupDir);
    const oldMeta = path.join(old.path, 'meta.json');
    fs.writeFileSync(oldMeta, JSON.stringify({ ...old, timestamp: Date.now() + 86400000 }));
    const latest = await createBackup(dbPath, backupDir);
    const withExtraFile = await createBackup(dbPath, backupDir);
    fs.writeFileSync(path.join(withExtraFile.path, 'notes.txt'), 'keep me');
    const incomplete = await createBackup(dbPath, backupDir);
    fs.unlinkSync(path.join(incomplete.path, 'state.vscdb'));
    const protectedLatest = await createBackup(dbPath, backupDir);
    const notes = path.join(backupDir, 'notes');
    fs.mkdirSync(notes);
    fs.writeFileSync(path.join(notes, 'notes.txt'), 'keep me');

    expect((await pruneBackups(backupDir, 0)).sort()).toEqual([old.path, latest.path].sort());
    expect(await pruneBackups(backupDir, 1)).toEqual([]);
    for (const dir of [protectedLatest.path, withExtraFile.path, incomplete.path, notes]) {
      expect(fs.existsSync(dir)).toBe(true);
    }
  });

  it('reports a missing database when a previously listed backup is unavailable', async () => {
    await writeSyntheticDb(dbPath, { k: 'v' });
    const backup = await createBackup(dbPath, backupDir);
    fs.unlinkSync(path.join(backup.path, 'state.vscdb'));
    await expect(restoreBackup(backup, dbPath)).rejects.toThrow('backup database is missing');
    expect(await readKeys(dbPath, ['k'])).toEqual({ k: 'v' });
  });

  it('prunes old backups keeping only requested count', async () => {
    await writeSyntheticDb(dbPath, { 'k': 'v' });

    for (let i = 0; i < 5; i++) {
      await createBackup(dbPath, backupDir);
      await new Promise((r) => setTimeout(r, 15));
    }

    let all = await listBackups(backupDir);
    expect(all.length).toBe(5);

    const deleted = await pruneBackups(backupDir, 2);
    expect(deleted.length).toBe(3);

    all = await listBackups(backupDir);
    expect(all.length).toBe(2);
  });
});
