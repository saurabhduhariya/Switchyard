import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '../../src/constants';
import { readKeys, writeKeys } from '../../src/db/StateDb';
import { SwitchJob, SwitchResultFile } from '../../src/switch/job';
import { runHelper, waitForExit } from '../../src/switch/helper/switch-helper';

describe('switch/helper/switch-helper', () => {
  let tmpDir: string;
  let dbPath: string;
  let backupDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchyard-helper-test-'));
    dbPath = path.join(tmpDir, 'state.vscdb');
    backupDir = path.join(tmpDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
  });

  describe('waitForExit', () => {
    it('resolves quickly if PID is not alive', async () => {
      // PID -1 or non-existent PID (999999999) is not alive
      await expect(
        waitForExit(999999999, { timeoutMs: 1000, pollIntervalMs: 50, settleDelayMs: 10 })
      ).resolves.toBeUndefined();
    });

    it('times out if PID remains alive', async () => {
      // process.pid is always alive
      await expect(
        waitForExit(process.pid, { timeoutMs: 200, pollIntervalMs: 50, settleDelayMs: 0 })
      ).rejects.toThrow(/Timed out waiting for IDE process/);
    });
  });

  describe('runHelper end-to-end', () => {
    it('successfully swaps tokens, verifies fingerprint, and writes resultFile', async () => {
      // 1. Seed initial database with Account A
      const initialAuth = 'initial-auth-token-a';
      await writeKeys(dbPath, {
        [KEYS.oauth]: initialAuth,
        [KEYS.userStatus]: 'status-a',
      });

      // 2. Prepare Account B target values
      const targetAuth = 'target-auth-token-b';
      const targetFingerprint = crypto
        .createHash('sha256')
        .update(targetAuth)
        .digest('hex')
        .slice(0, 12);

      const jobPath = path.join(tmpDir, 'test-job.json');
      const resultFile = path.join(tmpDir, 'test-result.json');

      const job: SwitchJob = {
        version: 1,
        parentPid: 0, // dead PID so waitForExit skips
        dbPath,
        targetEmail: 'user-b@example.com',
        targetFingerprint,
        values: {
          [KEYS.oauth]: targetAuth,
          [KEYS.userStatus]: 'status-b',
        },
        backupDir,
        relaunch: {
          exe: '', // empty so relaunch is skipped
          args: [],
        },
        resultFile,
      };

      fs.writeFileSync(jobPath, JSON.stringify(job), { mode: 0o600 });

      // 3. Run helper
      const result = await runHelper(jobPath);

      expect(result.ok).toBe(true);
      expect(result.error).toBeUndefined();
      expect(result.switchedAt).toBeDefined();

      // 4. Verify job file was deleted
      expect(fs.existsSync(jobPath)).toBe(false);

      // 5. Verify result file was written
      expect(fs.existsSync(resultFile)).toBe(true);
      const writtenResult = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as SwitchResultFile;
      expect(writtenResult.ok).toBe(true);

      // 6. Verify DB now contains Account B
      const verified = await readKeys(dbPath, [KEYS.oauth, KEYS.userStatus]);
      expect(verified[KEYS.oauth]).toBe(targetAuth);
      expect(verified[KEYS.userStatus]).toBe('status-b');
    });

    it('rolls back to original DB when fingerprint verification fails', async () => {
      // 1. Seed initial database with Account A
      const initialAuth = 'initial-auth-original';
      await writeKeys(dbPath, {
        [KEYS.oauth]: initialAuth,
      });

      // 2. Prepare job with mismatching expected fingerprint
      const jobPath = path.join(tmpDir, 'mismatch-job.json');
      const resultFile = path.join(tmpDir, 'mismatch-result.json');

      const job: SwitchJob = {
        version: 1,
        parentPid: 0,
        dbPath,
        targetEmail: 'user-fail@example.com',
        targetFingerprint: 'expected-mismatch-1234',
        values: {
          [KEYS.oauth]: 'some-other-token',
        },
        backupDir,
        relaunch: { exe: '', args: [] },
        resultFile,
      };

      fs.writeFileSync(jobPath, JSON.stringify(job), { mode: 0o600 });

      // 3. Run helper
      const result = await runHelper(jobPath);

      // Should fail and report error
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/Verification failed/);

      // 4. Verify DB was rolled back to original Account A
      const verified = await readKeys(dbPath, [KEYS.oauth]);
      expect(verified[KEYS.oauth]).toBe(initialAuth);

      // 5. Verify result file reflects failure
      const writtenResult = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as SwitchResultFile;
      expect(writtenResult.ok).toBe(false);
      expect(writtenResult.error).toMatch(/Verification failed/);
    });

    it('updates google.google-antigravity memento in state.vscdb with targetEmail', async () => {
      const initialAntigravity = JSON.stringify({
        'antigravity-storage': {
          'agy.onboarding.lastLoginUsername': 'old-user@example.com',
        },
      });
      await writeKeys(dbPath, {
        ['google.google-antigravity']: initialAntigravity,
        [KEYS.oauth]: 'token-1',
      });

      const targetAuth = 'token-2';
      const targetFingerprint = crypto
        .createHash('sha256')
        .update(targetAuth)
        .digest('hex')
        .slice(0, 12);
      const jobPath = path.join(tmpDir, 'test-agy-job.json');
      const resultFile = path.join(tmpDir, 'test-agy-result.json');

      const job: SwitchJob = {
        version: 1,
        parentPid: 0,
        dbPath,
        targetEmail: 'new-user@example.com',
        targetFingerprint,
        values: {
          [KEYS.oauth]: targetAuth,
        },
        backupDir,
        relaunch: { exe: '', args: [] },
        resultFile,
      };

      fs.writeFileSync(jobPath, JSON.stringify(job), { mode: 0o600 });
      const result = await runHelper(jobPath);
      expect(result.ok).toBe(true);

      const verified = await readKeys(dbPath, ['google.google-antigravity']);
      const parsed = JSON.parse(verified['google.google-antigravity']);
      expect(parsed['antigravity-storage']['agy.onboarding.lastLoginUsername']).toBe('new-user@example.com');
      expect(parsed['antigravity-storage']['jetski.onboarding.lastLoginUsername']).toBe('new-user@example.com');
    });

    it('writes step-by-step execution records to job.logFile when configured', async () => {
      const targetAuth = 'token-logged';
      const targetFingerprint = crypto
        .createHash('sha256')
        .update(targetAuth)
        .digest('hex')
        .slice(0, 12);
      const jobPath = path.join(tmpDir, 'test-logged-job.json');
      const resultFile = path.join(tmpDir, 'test-logged-result.json');
      const logFile = path.join(tmpDir, 'logs', 'switch-helper.log');

      const job: SwitchJob = {
        version: 1,
        parentPid: 0,
        dbPath,
        targetEmail: 'logged@example.com',
        targetFingerprint,
        values: { [KEYS.oauth]: targetAuth },
        backupDir,
        relaunch: { exe: '', args: [] },
        resultFile,
        logFile,
      };

      fs.writeFileSync(jobPath, JSON.stringify(job), { mode: 0o600 });
      const result = await runHelper(jobPath);
      expect(result.ok).toBe(true);
      expect(fs.existsSync(logFile)).toBe(true);
      const logContent = fs.readFileSync(logFile, 'utf8');
      // The helper log is redacted like the Output channel: no full email address.
      expect(logContent).not.toContain('logged@example.com');
      expect(logContent).toContain('target=l***@example.com');
      expect(logContent).toMatch(/Helper started/);
      expect(logContent).toMatch(/Token swap completed successfully/);
      expect(logContent).toMatch(/Wrote resultFile ok=true/);
    });

    describe('backup retention (switchyard.backupRetention)', () => {
      /** An old backup folder like createBackup makes, `ageMs` before now. */
      const oldBackup = (name: string, ageMs: number) => {
        const dir = path.join(backupDir, name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'state.vscdb'), 'old');
        fs.writeFileSync(
          path.join(dir, 'meta.json'),
          JSON.stringify({ id: name, timestamp: Date.now() - ageMs, sourceDb: dbPath, files: ['state.vscdb'] })
        );
        return dir;
      };
      const backupNames = () => fs.readdirSync(backupDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();

      async function runJob(extra: Partial<SwitchJob>, targetFingerprint?: string) {
        await writeKeys(dbPath, { [KEYS.oauth]: 'before' });
        const targetAuth = 'after-token';
        const jobPath = path.join(tmpDir, `retention-${Math.random().toString(16).slice(2)}.json`);
        const logFile = path.join(tmpDir, 'logs', 'switch-helper.log');
        const job: SwitchJob = {
          version: 1,
          parentPid: 0,
          dbPath,
          targetEmail: 'retention@example.com',
          targetFingerprint:
            targetFingerprint ?? crypto.createHash('sha256').update(targetAuth).digest('hex').slice(0, 12),
          values: { [KEYS.oauth]: targetAuth },
          backupDir,
          relaunch: { exe: '', args: [] },
          resultFile: path.join(tmpDir, 'retention-result.json'),
          logFile,
          ...extra,
        };
        fs.writeFileSync(jobPath, JSON.stringify(job), { mode: 0o600 });
        const result = await runHelper(jobPath);
        const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
        return { result, log };
      }

      it('keeps only the newest N after a successful switch, including the one it just made', async () => {
        const kept = oldBackup('2026-11-04T10-00-00.000Z', 1 * 3_600_000);
        oldBackup('2026-11-03T10-00-00.000Z', 2 * 3_600_000);
        oldBackup('2026-11-02T10-00-00.000Z', 3 * 3_600_000);
        oldBackup('2026-11-01T10-00-00.000Z', 4 * 3_600_000);

        const { result, log } = await runJob({ keepBackups: 2 });

        expect(result.ok).toBe(true);
        const names = backupNames();
        expect(names).toHaveLength(2);
        expect(names).toContain(path.basename(kept));
        expect(names.some((n) => !n.startsWith('2026-11-0'))).toBe(true); // the new backup
        expect(log).toContain('Removed 3 old backup(s), keeping 2');
      });

      it('deletes nothing when the switch fails, so the rollback backup survives', async () => {
        for (let i = 1; i <= 4; i++) oldBackup(`2026-11-0${i}T10-00-00.000Z`, i * 3_600_000);

        const { result } = await runJob({ keepBackups: 1 }, 'not-the-right-fingerprint');

        expect(result.ok).toBe(false);
        expect(backupNames()).toHaveLength(5); // 4 old + the one made for this switch
        const db = await readKeys(dbPath, [KEYS.oauth]);
        expect(db[KEYS.oauth]).toBe('before'); // rolled back
      });

      it('deletes nothing for a job from an older version without keepBackups', async () => {
        for (let i = 1; i <= 4; i++) oldBackup(`2026-11-0${i}T10-00-00.000Z`, i * 3_600_000);
        const { result } = await runJob({});
        expect(result.ok).toBe(true);
        expect(backupNames()).toHaveLength(5);
      });

      it('never deletes the backup it just made, even if an old one claims a newer time', async () => {
        const future = oldBackup('2026-12-31T10-00-00.000Z', -24 * 3_600_000); // clock skew
        oldBackup('2026-11-01T10-00-00.000Z', 3_600_000);

        const { result } = await runJob({ keepBackups: 1 });

        expect(result.ok).toBe(true);
        const names = backupNames();
        expect(names).not.toContain(path.basename(future));
        expect(names).toHaveLength(1);
        expect(names).not.toContain('2026-11-01T10-00-00.000Z');
      });
    });

    it('handles non-existent job file gracefully', async () => {
      const result = await runHelper('/non/existent/path/job.json');
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/Job file not found/);
    });
  });
});
