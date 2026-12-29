import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import { win32 as windowsPath } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverAgyHubEndpoint } from '../../src/platform/agyDaemon';
import {
  __resetWslCacheForTest,
  getWslDistrosOnWindows,
  resolveActiveWslDistro,
} from '../../src/platform/wsl';
import { setWslEnabled } from '../../src/platform/wslAvailability';
import { QuotaCollector } from '../../src/quota/QuotaCollector';
import {
  distroBasePath,
  distroName,
  inboxWslService,
  isWslExe,
  isWslPreflight,
  modernWslService,
  wslPreflight,
} from '../fixtures/windowsWsl';

vi.mock('node:child_process', () => ({
  execFile: vi.fn(),
  execFileSync: vi.fn(),
  execSync: vi.fn(),
}));
vi.mock('node:net', () => ({ createConnection: vi.fn() }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, statSync: vi.fn(actual.statSync) };
});

const nativePort = 32805;
const remotePort = 41737;
const legacyToken = '123a-b456';
const email = 'active@example.com';
const vhdPath = windowsPath.join(distroBasePath, 'ext4.vhdx');

function hub(pid: number, port: number, dir = 'antigravity') {
  return {
    Name: 'agy.exe',
    ProcessId: pid,
    CommandLine:
      '"C:\\Program Files\\Antigravity\\agy.exe" --hub --hub-port=' +
      port +
      ' --app_data_dir=' +
      dir,
  };
}

function listener(pid: number, port: number): string {
  return '  TCP  127.0.0.1:' + port + '  0.0.0.0:0  LISTENING  ' + pid + '\r\n';
}

describe('Windows startup quota and daemon discovery', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const execute = vi.mocked(childProcess.execFileSync);
  let processes: unknown[];
  let listeners: string;
  let preflight: () => object;
  let files: Set<string>;
  let directories: Set<string>;
  let running: string;
  let wslProcessList: string;
  let posixProcessList: string;
  let endpoints: Map<number, { email: string; token?: string }>;
  let requests: Array<{ port: number; token?: string }>;

  const wslCalls = () =>
    [...execute.mock.calls, ...vi.mocked(childProcess.execFile).mock.calls]
      .filter(([cmd]) => isWslExe(cmd))
      .map(([, args]) => args);
  const preflightCalls = () =>
    execute.mock.calls.filter(([cmd, args]) => isWslPreflight(cmd, args));

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
    vi.stubEnv('SWITCHYARD_TEST_WSL', '1');
    vi.stubEnv('SWITCHYARD_WSL_DISTRO', undefined);
    vi.stubEnv('WSL_DISTRO_NAME', undefined);
    vi.stubEnv('WSL_INTEROP', undefined);
    vi.stubEnv('SWITCHYARD_LIVE_DAEMON', '1');
    setWslEnabled(true);
    __resetWslCacheForTest();
    vi.clearAllMocks();
    processes = [];
    listeners = '';
    preflight = () => wslPreflight;
    files = new Set([modernWslService.Binary, vhdPath]);
    directories = new Set();
    running = distroName;
    wslProcessList =
      'user 42 0.0 0.1 123 456 ? Sl 10:00 0:00 /opt/language_server_linux_x64 --csrf_token=' +
      legacyToken +
      ' --extension_server_port=' +
      remotePort +
      '\n===SS===\n';
    posixProcessList = wslProcessList.split('===SS===')[0]!;
    endpoints = new Map();
    requests = [];

    execute.mockImplementation((cmd, args) => {
      if (isWslPreflight(cmd, args)) return JSON.stringify(preflight()) as unknown as Buffer;
      if (isWslExe(cmd)) {
        const output = Array.isArray(args) && args.includes('--running') ? running : wslProcessList;
        return Buffer.from(output, 'utf16le');
      }
      throw new Error('Unexpected command ' + cmd);
    });
    vi.mocked(childProcess.execFile).mockImplementation(((
      cmd: string,
      _args: string[],
      _options: childProcess.ExecFileOptions,
      callback: (error: Error | null, stdout: string) => void
    ) => {
      const basename = windowsPath.basename(cmd);
      queueMicrotask(() => {
        if (basename === 'netstat.exe') callback(null, listeners);
        else if (basename === 'powershell.exe') callback(null, JSON.stringify(processes));
        else callback(new Error('Unexpected command ' + cmd), '');
      });
      return { stdin: { end: vi.fn() } };
    }) as typeof childProcess.execFile);
    vi.mocked(childProcess.execSync).mockImplementation((cmd) => {
      if (cmd === 'ps aux') return posixProcessList as unknown as Buffer;
      throw new Error('Unexpected command ' + cmd);
    });
    vi.mocked(fs.statSync).mockImplementation((file) => {
      const name = String(file);
      if (isWslExe(name) || files.has(name)) return { isFile: () => true } as fs.Stats;
      if (directories.has(name)) return { isDirectory: () => true } as fs.Stats;
      throw new Error('Missing file ' + name);
    });

    vi.mocked(net.createConnection).mockImplementation(((
      options: net.TcpNetConnectOpts,
      connect: () => void
    ) => {
      const socket = Object.assign(new EventEmitter(), {
        setTimeout: vi.fn(),
        destroy: vi.fn(),
        write(request: string) {
          const token = request.match(/^x-codeium-csrf-token: (.+)\r$/im)?.[1];
          requests.push({ port: options.port, token });
          const endpoint = endpoints.get(options.port);
          if (!endpoint) {
            socket.emit('error', new Error('Connection refused'));
            return;
          }
          const authorized = endpoint.token === token;
          const response = request.includes('/RetrieveUserQuotaSummary ')
            ? {
                response: {
                  groups: [{ buckets: [{ bucketId: 'gemini-weekly', remainingFraction: 0.75 }] }],
                },
              }
            : { userStatus: { email: endpoint.email } };
          socket.emit(
            'data',
            'HTTP/1.1 ' +
              (authorized ? '200 OK' : '403 Forbidden') +
              '\r\n\r\n' +
              JSON.stringify(response)
          );
          socket.emit('end');
        },
      });
      queueMicrotask(connect);
      return socket;
    }) as typeof net.createConnection);
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    setWslEnabled(true);
    __resetWslCacheForTest();
  });

  it('never runs the inbox stub when there are no registered distributions', async () => {
    preflight = () => ({});
    expect((await new QuotaCollector().getQuotaResult()).error?.kind).toBe('no-language-server');
    expect(preflightCalls()).toHaveLength(1);
    expect(wslCalls()).toEqual([]);
  });

  it.each([false, true])(
    'discovers a tokenless native hub with WSL installed = %s without probing WSL',
    async (installed) => {
      if (!installed) preflight = () => ({});
      processes = [hub(34, nativePort)];
      listeners = listener(34, nativePort);
      endpoints.set(nativePort, { email });

      expect((await new QuotaCollector().getQuotaSummary())?.gemini.weekly?.remainingPercent).toBe(
        75
      );
      expect(await discoverAgyHubEndpoint({ includeWsl: true })).toMatchObject({
        port: nativePort,
        token: '',
        pid: 34,
      });
      expect(
        requests.every((request) => request.port === nativePort && request.token === undefined)
      ).toBe(true);
      expect(preflightCalls()).toHaveLength(0);
      expect(wslCalls()).toEqual([]);
    }
  );

  it('uses a running WSL language server when native discovery finds no daemon', async () => {
    endpoints.set(remotePort, { email, token: legacyToken });
    expect((await new QuotaCollector().getQuotaSummary())?.source).toBe('live');
    expect(wslCalls()).toEqual([
      ['-l', '--running', '-q'],
      ['-d', distroName, '-e', 'sh', '-c', expect.stringContaining('ps aux')],
    ]);
    expect(
      requests.every((request) => request.port === remotePort && request.token === legacyToken)
    ).toBe(true);
  });

  it('keeps an explicitly targeted WSL remote on its own daemon', async () => {
    processes = [hub(34, nativePort)];
    listeners = listener(34, nativePort);
    endpoints.set(nativePort, { email: 'other@example.com' });
    endpoints.set(remotePort, { email, token: legacyToken });

    const collector = new QuotaCollector(undefined, { isWslRemote: true, wslDistro: distroName });
    expect((await collector.getQuotaSummary(undefined, { expectedEmail: email }))?.source).toBe(
      'live'
    );
    expect(requests.map((request) => request.port)).not.toContain(nativePort);
  });

  it('stops launching WSL immediately when disabled and rediscovers after re-enabling', async () => {
    endpoints.set(remotePort, { email, token: legacyToken });
    const collector = new QuotaCollector(undefined, { isWslRemote: true, wslDistro: distroName });
    expect((await collector.getQuotaSummary())?.source).toBe('live');
    execute.mockClear();
    requests = [];

    setWslEnabled(false);
    expect((await collector.getQuotaResult()).error?.kind).toBe('no-language-server');
    expect(getWslDistrosOnWindows()).toEqual([]);
    expect(requests).toEqual([]);
    expect(preflightCalls()).toHaveLength(0);
    expect(wslCalls()).toEqual([]);

    setWslEnabled(true);
    expect((await collector.getQuotaSummary())?.source).toBe('live');
    expect(preflightCalls()).toHaveLength(1);
  });

  it('fails closed when registry access is denied and rechecks after cache expiry', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    preflight = () => {
      throw new Error('Access denied');
    };
    const collector = new QuotaCollector();

    expect(await collector.getQuotaSummary()).toBeUndefined();
    preflight = () => wslPreflight;
    expect(await collector.getQuotaSummary()).toBeUndefined();
    expect(wslCalls()).toEqual([]);
    expect(preflightCalls()).toHaveLength(1);

    now.mockReturnValue(61_000);
    endpoints.set(remotePort, { email, token: legacyToken });
    expect((await collector.getQuotaSummary())?.source).toBe('live');
    expect(preflightCalls()).toHaveLength(2);
  });

  it.each([
    'missing disk',
    'missing service binary',
    'disabled service',
    'disabled VM feature',
    'unknown features',
    'incomplete registration',
  ])('never runs WSL for a registration with %s', async (problem) => {
    if (problem === 'missing disk') files.delete(vhdPath);
    if (problem === 'missing service binary') files.delete(modernWslService.Binary);
    if (problem === 'disabled service')
      preflight = () => ({ ...wslPreflight, Services: [{ ...modernWslService, Start: 4 }] });
    if (problem === 'disabled VM feature')
      preflight = () => ({
        ...wslPreflight,
        Features: [{ Name: 'VirtualMachinePlatform', InstallState: 2 }],
      });
    if (problem === 'unknown features') preflight = () => ({ ...wslPreflight, Features: [] });
    if (problem === 'incomplete registration')
      preflight = () => ({
        ...wslPreflight,
        Distros: [{ ...wslPreflight.Distros[0], State: 3 }],
      });

    expect(await new QuotaCollector().getQuotaSummary()).toBeUndefined();
    expect(preflightCalls()).toHaveLength(1);
    expect(wslCalls()).toEqual([]);
  });

  it('backs off if a runtime that passed preflight fails its running-distribution query', async () => {
    const originalExec = execute.getMockImplementation()!;
    execute.mockImplementation((cmd, args, options) => {
      if (isWslExe(cmd)) throw new Error('WSL runtime failed');
      return originalExec(cmd, args, options);
    });

    expect(await new QuotaCollector().getQuotaSummary()).toBeUndefined();
    expect(await new QuotaCollector().getQuotaSummary()).toBeUndefined();
    expect(wslCalls()).toEqual([['-l', '--running', '-q']]);
    expect(preflightCalls()).toHaveLength(1);
  });

  it('does not start stopped distributions during implicit discovery or WSL context resolution', async () => {
    running = '';
    expect(await new QuotaCollector().getQuotaSummary()).toBeUndefined();
    expect(await discoverAgyHubEndpoint({ includeWsl: true })).toBeUndefined();
    expect(getWslDistrosOnWindows({ runningOnly: true, targetDistro: distroName })).toEqual([]);
    expect(resolveActiveWslDistro()).toBeUndefined();
    expect(wslCalls().length).toBeGreaterThan(0);
    expect(wslCalls().every((args) => JSON.stringify(args) === '["-l","--running","-q"]')).toBe(
      true
    );
  });

  it.each([1, 2])('keeps inbox WSL%d with a registered file system usable', async (version) => {
    files.add(inboxWslService.Binary);
    directories.add(windowsPath.join(distroBasePath, 'rootfs'));
    preflight = () => ({
      ...wslPreflight,
      Distros: [{ ...wslPreflight.Distros[0], Version: version }],
      Services: [inboxWslService],
      Features: [
        { Name: 'Microsoft-Windows-Subsystem-Linux', InstallState: 1 },
        { Name: 'VirtualMachinePlatform', InstallState: version === 2 ? 1 : 2 },
      ],
    });
    endpoints.set(remotePort, { email, token: legacyToken });

    expect((await new QuotaCollector().getQuotaSummary())?.source).toBe('live');
    expect(wslCalls()).toHaveLength(2);
  });

  it('uses a custom VHD filename for an imported-in-place distribution', async () => {
    files.delete(vhdPath);
    files.add(windowsPath.join(distroBasePath, 'work-disk.vhdx'));
    preflight = () => ({
      ...wslPreflight,
      Distros: [{ ...wslPreflight.Distros[0], VhdFileName: 'work-disk.vhdx' }],
    });
    expect(getWslDistrosOnWindows()).toEqual([distroName]);
    expect(wslCalls()).toEqual([]);
  });

  it('accepts a healthy Store runtime when WindowsApps ACLs hide its registered service binary', async () => {
    const storeLocation =
      'C:\\Program Files\\WindowsApps\\MicrosoftCorporationII.WindowsSubsystemForLinux_1.2.5.0_x64__8wekyb3d8bbwe';
    const binary = windowsPath.join(storeLocation, 'wslservice.exe');
    const stat = vi.mocked(fs.statSync);
    const originalStat = stat.getMockImplementation()!;
    stat.mockImplementation((file, options) => {
      if (file === binary) throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
      return originalStat(file, options);
    });
    preflight = () => ({
      ...wslPreflight,
      Services: [{ ...modernWslService, Binary: binary }],
      StoreLocations: [storeLocation],
    });
    endpoints.set(remotePort, { email, token: legacyToken });
    expect((await new QuotaCollector().getQuotaSummary())?.source).toBe('live');
    expect(wslCalls()).toHaveLength(2);
  });

  it('skips malformed hubs and stale listeners and selects the requested account', async () => {
    processes = [
      { ...hub(1, 32001), CommandLine: 'agy.exe --add-dir="C:\\other --hub --hub-port=32001"' },
      hub(2, 32002), // Its claimed port is owned by another PID.
      hub(3, 32003, 'another-app'),
      hub(4, 32004), // Listener disappears before the RPC.
      hub(5, 32005), // A different account answers.
      hub(6, nativePort),
    ];
    listeners =
      listener(1, 32001) +
      listener(12, 32002) +
      listener(3, 32003) +
      listener(4, 32004) +
      listener(5, 32005) +
      listener(6, nativePort);
    endpoints.set(32001, { email });
    endpoints.set(32002, { email });
    endpoints.set(32003, { email });
    endpoints.set(32005, { email: 'other@example.com' });
    endpoints.set(nativePort, { email });

    expect(
      (await new QuotaCollector().getQuotaSummary(undefined, { expectedEmail: email }))?.source
    ).toBe('live');
    expect([...new Set(requests.map((request) => request.port))]).toEqual([
      32004,
      32005,
      nativePort,
    ]);
    expect(wslCalls()).toEqual([]);
  });

  it('requires the legacy CSRF flag and sends its complete value', async () => {
    const exe = 'language_server_windows_x64.exe';
    processes = [
      { Name: exe, ProcessId: 1, CommandLine: exe + ' --server_port=32001' },
      {
        Name: exe,
        ProcessId: 2,
        CommandLine: exe + ' --server_port=32002 --csrf_token=' + legacyToken + 'XYZ',
      },
      {
        Name: exe,
        ProcessId: 3,
        CommandLine: exe + ' --server_port=' + nativePort + ' --csrf_token="' + legacyToken + '"',
      },
    ];
    listeners = listener(1, 32001) + listener(2, 32002) + listener(3, nativePort);
    endpoints.set(32001, { email });
    endpoints.set(32002, { email, token: legacyToken });
    endpoints.set(nativePort, { email, token: legacyToken });

    expect((await new QuotaCollector().getQuotaSummary())?.source).toBe('live');
    expect(requests).not.toHaveLength(0);
    expect(
      requests.every((request) => request.port === nativePort && request.token === legacyToken)
    ).toBe(true);
    expect(wslCalls()).toEqual([]);
  });

  it('rediscovers a restarted native hub when its cached port stops responding', async () => {
    const collector = new QuotaCollector();
    processes = [hub(34, nativePort)];
    listeners = listener(34, nativePort);
    endpoints.set(nativePort, { email });
    expect((await collector.getQuotaSummary())?.source).toBe('live');

    const restartedPort = nativePort + 1;
    processes = [hub(35, restartedPort)];
    listeners = listener(35, restartedPort);
    endpoints.delete(nativePort);
    endpoints.set(restartedPort, { email });

    expect((await collector.getQuotaSummary())?.source).toBe('live');
    expect(requests.at(-1)?.port).toBe(restartedPort);
    expect(wslCalls()).toEqual([]);
  });

  it('can find RPC on another port owned by the native hub', async () => {
    const rpcPort = nativePort + 1;
    processes = [hub(34, nativePort)];
    listeners = listener(34, nativePort) + listener(34, rpcPort);
    endpoints.set(rpcPort, { email });

    expect((await new QuotaCollector().getQuotaSummary())?.source).toBe('live');
    expect(requests.at(-1)?.port).toBe(rpcPort);
    expect(wslCalls()).toEqual([]);
  });

  it.each(['linux', 'darwin'] as const)('keeps legacy quota discovery on %s', async (platform) => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform });
    endpoints.set(remotePort, { email, token: legacyToken });

    expect((await new QuotaCollector().getQuotaSummary())?.source).toBe('live');
    expect(childProcess.execSync).toHaveBeenCalledWith('ps aux', expect.any(Object));
    expect(execute).not.toHaveBeenCalled();
    expect(childProcess.execFile).not.toHaveBeenCalled();
    expect(wslCalls()).toEqual([]);
  });
});
