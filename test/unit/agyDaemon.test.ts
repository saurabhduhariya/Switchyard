import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as realChildProcess from 'node:child_process';
import * as realFs from 'node:fs';
import * as realOs from 'node:os';
import * as path from 'node:path';

const testHome = realFs.mkdtempSync(path.join(realOs.tmpdir(), 'switchyard-agy-kill-'));

// killAgyHubDaemon deletes cache files under the home folder and runs pkill.
// Point the home folder at a temp dir and record execFileSync calls instead of running them.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => testHome };
});
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: vi.fn() };
});

import * as child_process from 'node:child_process';
import {
  AGY_HUB_PROCESS_PATTERN,
  AGY_HUB_SPACED_PATH_PATTERN,
  WSL_AGY_HUB_CLEANUP_SCRIPT,
  killAgyHubDaemon,
} from '../../src/platform/agyDaemon';

/** Command lines (argv joined by spaces, as pgrep -f sees them). */
const DAEMONS = [
  // Real hub started by Antigravity 2.6 on Linux (seen with `ps -eo pid,args`).
  '/home/saurabh/.gemini/bin/agy --hub --hub-port=32805 --app_data_dir=antigravity --add-dir=/home/saurabh/Documents/Switchyard',
  '/home/u/.gemini/bin/agy --hub --app_data_dir=antigravity',
  '/opt/antigravity/resources/app/extensions/agy/bin/agy --hub',
  'agy hub',
  '/x/agy --app_data_dir=antigravity --hub',
  '/x/agy --hub-port=41737',
  '/mnt/c/Users/u/.gemini/bin/agy.exe --hub',
];
const NOT_DAEMONS = [
  '/x/agy chat',
  '/x/agy --hubris',
  '/x/agy chat /tmp/agy --hub',
  '/opt/antigravity/antigravity --type=utility --ext=/opt/antigravity/resources/app/extensions/agy hub',
  `sh -c pkill -9 -f '${AGY_HUB_PROCESS_PATTERN}' 2>/dev/null || true; rm -f x`,
  'vim /tmp/agy --hub',
  '/x/notagy --hub',
  '/usr/share/antigravity/antigravity --type=renderer',
];

function hasCommand(cmd: string): boolean {
  if (process.platform === 'win32') return false;
  return realChildProcess.spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
}

/** Starts a sleeping node process whose command line starts with `argv0 ...args`. */
function fakeProcess(argv0: string, args: string[]): realChildProcess.ChildProcess {
  const title = [argv0, ...args].join(' ');
  return realChildProcess.spawn(
    process.execPath,
    ['-e', `process.title = ${JSON.stringify(title)}; setTimeout(() => {}, 30000)`],
    { argv0, stdio: 'ignore' }
  );
}

async function waitFor(check: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

function commandLineVisible(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    const args = realFs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return args.length > 0 && !args.includes('setTimeout');
  } catch {
    if (process.platform !== 'darwin') return false;
    const args = realChildProcess.spawnSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' });
    return args.status === 0 && Boolean(args.stdout.trim()) && !args.stdout.includes('setTimeout');
  }
}

describe('AGY_HUB_PROCESS_PATTERN', () => {
  it('uses only POSIX extended regex syntax and no single quotes', () => {
    expect(AGY_HUB_PROCESS_PATTERN).not.toMatch(/\(\?|\\[dDsSwWbB]|'/);
  });

  it.each(DAEMONS)('matches the agy hub daemon %s', (cmd) => {
    expect(new RegExp(AGY_HUB_PROCESS_PATTERN).test(cmd)).toBe(true);
  });

  it.each(NOT_DAEMONS)('does not match %s', (cmd) => {
    expect(new RegExp(AGY_HUB_PROCESS_PATTERN).test(cmd)).toBe(false);
  });

  it('is the pattern used in the WSL cleanup script, which still removes the cached files', () => {
    expect(WSL_AGY_HUB_CLEANUP_SCRIPT).toContain(`pkill -9 -f '${AGY_HUB_PROCESS_PATTERN}' 2>/dev/null || true; `);
    for (const file of ['daemon/hub_"*.json', 'user_status.json', 'agyhub_summaries_proto.pb']) {
      expect(WSL_AGY_HUB_CLEANUP_SCRIPT).toContain(`$HOME/.gemini/antigravity/${file}`);
    }
  });

  it('checks the executable name before matching hub commands with spaces in the path', () => {
    const pattern = new RegExp(AGY_HUB_SPACED_PATH_PATTERN);
    expect(pattern.test('/home/some user/.gemini/bin/agy --hub')).toBe(true);
    expect(pattern.test('/mnt/c/Program Files/Antigravity IDE/resources/app/extensions/agy/bin/agy.exe --hub')).toBe(true);
    expect(pattern.test('/home/some user/.gemini/bin/agy --hubris')).toBe(false);
    expect(pattern.test('/x/agy chat /tmp/agy --hub')).toBe(false);
    expect(WSL_AGY_HUB_CLEANUP_SCRIPT).toContain("pgrep -x 'agy(\\.exe)?'");
  });
});

describe.skipIf(!hasCommand('pgrep'))('AGY_HUB_PROCESS_PATTERN with the real pgrep', () => {
  const procs: Array<{ child: realChildProcess.ChildProcess; daemon: boolean; label: string }> = [];

  beforeAll(async () => {
    procs.push(
      {
        // Same arguments as the real hub Antigravity 2.6 starts on Linux.
        child: fakeProcess('/home/saurabh/.gemini/bin/agy', [
          '--hub',
          '--hub-port=32805',
          '--app_data_dir=antigravity',
          '--add-dir=/home/saurabh/Documents/Switchyard',
        ]),
        daemon: true,
        label: 'real Antigravity 2.6 hub command line',
      },
      { child: fakeProcess('/home/u/.gemini/bin/agy', ['--hub', '--app_data_dir=antigravity']), daemon: true, label: 'agy --hub' },
      { child: fakeProcess('agy', ['hub']), daemon: true, label: 'agy hub' },
      { child: fakeProcess('/x/agy', ['--app_data_dir=antigravity', '--hub']), daemon: true, label: 'agy ... --hub' },
      { child: fakeProcess('/x/agy', ['chat']), daemon: false, label: 'agy chat' },
      {
        child: fakeProcess('/opt/antigravity/antigravity', ['--ext=/opt/antigravity/resources/app/extensions/agy', 'hub']),
        daemon: false,
        label: 'IDE process with an agy path argument',
      },
      { child: fakeProcess('vim', ['/tmp/agy', '--hub']), daemon: false, label: 'vim /tmp/agy --hub' }
    );
    await waitFor(() => procs.every((p) => commandLineVisible(p.child.pid)));
  });

  afterAll(() => {
    for (const p of procs) p.child.kill('SIGKILL');
  });

  it('is accepted by pgrep (exit 0 or 1, never 2 for a bad regex)', () => {
    const r = realChildProcess.spawnSync('pgrep', ['-f', AGY_HUB_PROCESS_PATTERN], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect([0, 1]).toContain(r.status);
  });

  it('lists exactly the fake hub daemons among the test processes', () => {
    const r = realChildProcess.spawnSync('pgrep', ['-P', String(process.pid), '-f', AGY_HUB_PROCESS_PATTERN], {
      encoding: 'utf8',
    });
    const found = new Set(r.stdout.split(/\s+/).filter(Boolean).map(Number));
    for (const p of procs) {
      expect(found.has(p.child.pid!), p.label).toBe(p.daemon);
    }
  });
});

describe.skipIf(!hasCommand('pkill') || !hasCommand('sh'))('WSL cleanup script run by sh', () => {
  it('kills the hub, spares other processes and itself, and then removes the cached files', async () => {
    const home = realFs.mkdtempSync(path.join(realOs.tmpdir(), 'switchyard-wsl-script-'));
    const daemonDir = path.join(home, '.gemini', 'antigravity', 'daemon');
    realFs.mkdirSync(daemonDir, { recursive: true });
    const cached = [
      path.join(daemonDir, 'hub_41737.json'),
      path.join(home, '.gemini', 'antigravity', 'user_status.json'),
      path.join(home, '.gemini', 'antigravity', 'agyhub_summaries_proto.pb'),
    ];
    for (const f of cached) realFs.writeFileSync(f, '{}');

    const hub = fakeProcess('/home/u/.gemini/bin/agy', ['--hub']);
    const other = fakeProcess('/x/agy', ['chat']);
    let hubSignal: NodeJS.Signals | null = null;
    hub.on('exit', (_code, signal) => (hubSignal = signal));

    try {
      await waitFor(() => commandLineVisible(hub.pid) && commandLineVisible(other.pid));
      // Only for this test: limit pkill to children of the test process so a real
      // Antigravity daemon on the developer's machine is never touched.
      const script = WSL_AGY_HUB_CLEANUP_SCRIPT
        .replace('pkill -9 -f', `pkill -9 -P ${process.pid} -f`)
        .replace('pgrep -x', `pgrep -P ${process.pid} -x`);
      expect(script).not.toBe(WSL_AGY_HUB_CLEANUP_SCRIPT);

      const r = realChildProcess.spawnSync('sh', ['-c', script], { env: { ...process.env, HOME: home } });

      // The shell must not kill itself, otherwise the rm after pkill never runs.
      expect(r.signal).toBeNull();
      expect(r.status).toBe(0);
      expect(await waitFor(() => hubSignal !== null)).toBe(true);
      expect(hubSignal).toBe('SIGKILL');
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
      for (const f of cached) expect(realFs.existsSync(f), f).toBe(false);
    } finally {
      hub.kill('SIGKILL');
      other.kill('SIGKILL');
      realFs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('killAgyHubDaemon', () => {
  const savedLive = process.env.SWITCHYARD_LIVE_DAEMON;
  const savedGeminiHome = process.env.GEMINI_CLI_HOME;

  afterEach(() => {
    vi.mocked(child_process.execFileSync).mockReset();
    if (savedLive === undefined) delete process.env.SWITCHYARD_LIVE_DAEMON;
    else process.env.SWITCHYARD_LIVE_DAEMON = savedLive;
    if (savedGeminiHome === undefined) delete process.env.GEMINI_CLI_HOME;
    else process.env.GEMINI_CLI_HOME = savedGeminiHome;
  });

  afterAll(() => {
    realFs.rmSync(testHome, { recursive: true, force: true });
  });

  it('does nothing during tests unless the live-daemon switch is set', () => {
    delete process.env.SWITCHYARD_LIVE_DAEMON;
    killAgyHubDaemon();
    expect(child_process.execFileSync).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('runs pkill -9 -f with the POSIX pattern and clears hub files', () => {
    process.env.SWITCHYARD_LIVE_DAEMON = '1';
    process.env.GEMINI_CLI_HOME = path.join(testHome, '.gemini');
    const daemonDir = path.join(testHome, '.gemini', 'antigravity', 'daemon');
    realFs.mkdirSync(daemonDir, { recursive: true });
    const hubFile = path.join(daemonDir, 'hub_41737.json');
    const statusFile = path.join(testHome, '.gemini', 'antigravity', 'user_status.json');
    realFs.writeFileSync(hubFile, JSON.stringify({ httpPort: 41737 }));
    realFs.writeFileSync(statusFile, '{}');

    killAgyHubDaemon();

    const pkillCalls = vi.mocked(child_process.execFileSync).mock.calls.filter(([cmd]) => cmd === 'pkill');
    expect(pkillCalls).toHaveLength(1);
    expect(pkillCalls[0]![1]).toEqual(['-9', '-f', AGY_HUB_PROCESS_PATTERN]);
    expect(realFs.existsSync(hubFile)).toBe(false);
    expect(realFs.existsSync(statusFile)).toBe(false);
  });
});
