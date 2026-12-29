import * as child_process from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  getUsableWindowsWslDistros,
  invalidateWslAvailability,
  isWslEnabled,
  markWslUnavailable,
  windowsWslExecutable,
} from './wslAvailability';

let cachedIsWsl: boolean | undefined;
let cachedWslHomes: { enabled: boolean; homes: string[] } | undefined;

export interface WslLinuxUserHome {
  distro: string;
  linuxHome: string;
  uncHome: string;
}

let cachedRegistration: ReturnType<typeof getUsableWindowsWslDistros> | undefined;
const cachedWslDistroHomes = new Map<string, WslLinuxUserHome | null>();

/**
 * Reset cached WSL state for testing purposes.
 */
export function __resetWslCacheForTest(): void {
  cachedIsWsl = undefined;
  cachedWslHomes = undefined;
  cachedRegistration = undefined;
  cachedWslDistroHomes.clear();
  invalidateWslAvailability();
}

/**
 * Returns true when running inside a Linux WSL1/WSL2 environment on Windows.
 */
export function isWsl(): boolean {
  if (process.env.VITEST && !process.env.SWITCHYARD_TEST_WSL) {
    return false;
  }
  if (cachedIsWsl !== undefined) {
    return cachedIsWsl;
  }
  if (process.platform !== 'linux') {
    cachedIsWsl = false;
    return false;
  }
  try {
    if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) {
      cachedIsWsl = true;
      return true;
    }
    if (fs.existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')) {
      cachedIsWsl = true;
      return true;
    }
    if (fs.existsSync('/proc/version')) {
      const ver = fs.readFileSync('/proc/version', 'utf8');
      cachedIsWsl = /microsoft|wsl/i.test(ver);
      return cachedIsWsl;
    }
  } catch {}

  cachedIsWsl = false;
  return false;
}

/**
 * Converts a WSL POSIX path (/home/... or /mnt/c/...) to a Windows path (\\wsl.localhost\... or C:\...)
 * so Windows binaries like Antigravity.exe can open it.
 */
export function toWindowsPath(linuxPath: string): string {
  if (!linuxPath || !isWsl()) return linuxPath;
  if (isWslEnabled()) {
    try {
      const out = child_process
        .execFileSync('wslpath', ['-w', linuxPath], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 2000,
        })
        .trim();
      if (out) return out;
    } catch {}
  }
  const m = linuxPath.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
  if (m?.[1] && m[2] !== undefined) {
    return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
  }
  return linuxPath;
}

/**
 * Returns candidate Windows user home directories mounted at /mnt/c/Users/<User> when running in WSL.
 */
export function getWslWindowsUserHomes(): string[] {
  if (!isWsl()) return [];
  const enabled = isWslEnabled();
  if (cachedWslHomes?.enabled === enabled) {
    return cachedWslHomes.homes;
  }

  const homes: string[] = [];

  if (enabled) {
    try {
      const rawWinProfile = child_process
        .execFileSync('cmd.exe', ['/d', '/s', '/c', 'echo %USERPROFILE%'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
          timeout: 2500,
        })
        .trim();
      if (rawWinProfile && !rawWinProfile.includes('%USERPROFILE%')) {
        const posixPath = child_process
          .execFileSync('wslpath', ['-u', rawWinProfile], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 2000,
          })
          .trim();
        if (posixPath && fs.existsSync(posixPath)) homes.push(posixPath);
      }
    } catch {}
  }

  const usersRoot = '/mnt/c/Users';
  if (fs.existsSync(usersRoot)) {
    try {
      for (const entry of fs.readdirSync(usersRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (['Public', 'Default', 'Default User', 'All Users'].includes(entry.name)) continue;
        const full = path.posix ? path.posix.join(usersRoot, entry.name) : `${usersRoot}/${entry.name}`;
        if (!homes.includes(full)) {
          homes.push(full);
        }
      }
    } catch {}
  }

  cachedWslHomes = { enabled, homes };
  return homes;
}

function decodeWslCliOutput(raw: Buffer | string): string {
  let text: string;
  if (typeof raw === 'string') {
    text = raw;
  } else {
    const hasBom = raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe;
    const hasNul = raw.includes(0);
    text = raw.toString(hasBom || hasNul ? 'utf16le' : 'utf8');
  }
  return text.replace(/^\uFEFF/, '').replace(/\0/g, '');
}

/**
 * Extracts a WSL distro name from a VS Code remote authority such as `wsl+Ubuntu-24.04` or `wsl%2BUbuntu-24.04`.
 */
export function extractWslDistroFromRemoteAuthority(authority?: string): string | undefined {
  if (!authority) return undefined;
  let decoded = authority;
  try {
    decoded = decodeURIComponent(authority);
  } catch {
    // keep raw authority if malformed percent encoding
  }
  const match = decoded.match(/^wsl\+(.+)$/i);
  const distro = match?.[1]?.trim();
  return distro || undefined;
}

type WslExecOptions = { timeout: number; input?: string; discardOutput?: boolean };

function execWindowsWsl(args: string[], options: WslExecOptions): Buffer {
  if (getUsableWindowsWslDistros().size === 0) throw new Error('WSL is unavailable');
  return child_process.execFileSync(windowsWslExecutable(), args, {
    input: options.input,
    stdio: [options.input === undefined ? 'ignore' : 'pipe', options.discardOutput ? 'ignore' : 'pipe', 'ignore'],
    windowsHide: true,
    timeout: options.timeout,
  });
}

/** Run a fixed shell command in a validated distribution. Pass dynamic data through stdin. */
export function execWslInDistro(distro: string, command: string, options: WslExecOptions): string {
  const registered = getUsableWindowsWslDistros().get(distro.toLowerCase());
  if (!registered) throw new Error('WSL distribution is unavailable');
  const output = execWindowsWsl(['-d', registered, '-e', 'sh', '-c', command], options);
  return options.discardOutput ? '' : decodeWslCliOutput(output);
}

/** List usable registered distros. Only query the CLI when their running state is needed. */
export function getWslDistrosOnWindows(options?: {
  runningOnly?: boolean;
  targetDistro?: string;
}): string[] {
  const registered = getUsableWindowsWslDistros();
  const target = (options?.targetDistro || process.env.SWITCHYARD_WSL_DISTRO)?.toLowerCase();
  const distros = target ? [registered.get(target)].filter((d) => d !== undefined) : [...registered.values()];
  if (distros.length === 0 || !options?.runningOnly) return distros;

  try {
    const raw = execWindowsWsl(['-l', '--running', '-q'], { timeout: 2500 });
    const running = new Set(decodeWslCliOutput(raw).split(/\r?\n/).map((line) => line.trim().toLowerCase()));
    return distros.filter((distro) => running.has(distro.toLowerCase()));
  } catch {
    markWslUnavailable();
    return [];
  }
}

function buildWslUncPath(distro: string, linuxPath: string): string {
  const rel = linuxPath.replace(/^\/+/, '').replace(/\//g, '\\');
  return rel ? `\\\\wsl.localhost\\${distro}\\${rel}` : `\\\\wsl.localhost\\${distro}`;
}

/**
 * Resolves the Linux home directory and its `\\wsl.localhost\...` UNC equivalent for a WSL distro on Windows.
 */
export function resolveWslDistroLinuxHome(distro: string): WslLinuxUserHome | undefined {
  const registered = getUsableWindowsWslDistros();
  if (!registered.has(distro.toLowerCase())) return undefined;
  if (cachedRegistration !== registered) {
    cachedRegistration = registered;
    cachedWslDistroHomes.clear();
  }

  const cached = cachedWslDistroHomes.get(distro);
  if (cached !== undefined) return cached ?? undefined;

  try {
    const output = execWslInDistro(distro, 'printf %s "$HOME"', { timeout: 2500 });
    const linuxHome = output.split(/\r?\n/)[0]?.trim();
    if (linuxHome && linuxHome.startsWith('/')) {
      const resolved: WslLinuxUserHome = {
        distro,
        linuxHome,
        uncHome: buildWslUncPath(distro, linuxHome),
      };
      cachedWslDistroHomes.set(distro, resolved);
      return resolved;
    }
  } catch {}

  if (!getUsableWindowsWslDistros().has(distro.toLowerCase())) return undefined;
  try {
    const uncHomeRoot = buildWslUncPath(distro, '/home');
    if (fs.existsSync(uncHomeRoot)) {
      const entries = fs.readdirSync(uncHomeRoot, { withFileTypes: true });
      const userDirs = entries
        .filter((e) => e.isDirectory() && e.name !== 'lost+found')
        .map((e) => e.name);
      const preferred =
        userDirs.find((name) => fs.existsSync(`${uncHomeRoot}\\${name}\\.gemini`)) ??
        (userDirs.length === 1 ? userDirs[0] : undefined);
      if (preferred) {
        const resolved: WslLinuxUserHome = {
          distro,
          linuxHome: `/home/${preferred}`,
          uncHome: `${uncHomeRoot}\\${preferred}`,
        };
        cachedWslDistroHomes.set(distro, resolved);
        return resolved;
      }
    }
  } catch {}

  cachedWslDistroHomes.set(distro, null);
  return undefined;
}

/**
 * Returns WSL Linux user home descriptors (`{ distro, linuxHome, uncHome }`) reachable from Windows.
 */
export function getWslLinuxUserHomesOnWindows(options?: {
  runningOnly?: boolean;
  targetDistro?: string;
}): WslLinuxUserHome[] {
  const homes: WslLinuxUserHome[] = [];
  const seenUnc = new Set<string>();
  for (const distro of getWslDistrosOnWindows(options)) {
    const home = resolveWslDistroLinuxHome(distro);
    const uncKey = home?.uncHome.toLowerCase();
    if (home && uncKey && !seenUnc.has(uncKey)) {
      seenUnc.add(uncKey);
      homes.push(home);
    }
  }
  return homes;
}

export interface WorkspaceRemoteLike {
  remoteName?: string;
  workspaceFile?: { authority?: string };
  workspaceFolders?: ReadonlyArray<{ uri: { authority?: string } }>;
}

export interface WslContext {
  isWslRemote: boolean;
  wslDistro?: string;
}

/**
 * Resolves whether the current VS Code window targets a WSL remote and extracts the distro name if present.
 */
export function resolveWslContextFromWorkspace(input: WorkspaceRemoteLike): WslContext {
  let wslDistro = extractWslDistroFromRemoteAuthority(input.workspaceFile?.authority);
  if (!wslDistro && input.workspaceFolders) {
    for (const folder of input.workspaceFolders) {
      wslDistro = extractWslDistroFromRemoteAuthority(folder.uri?.authority);
      if (wslDistro) break;
    }
  }
  const isWslRemote = input.remoteName === 'wsl' || Boolean(wslDistro) || isWsl();
  if (isWslRemote && !wslDistro) {
    wslDistro = resolveActiveWslDistro();
  }
  return { isWslRemote, wslDistro };
}

/**
 * Safely extracts WSL remote context from a VS Code API namespace object
 * without hard-failing if a test mock omits `env` or `workspace`.
 */
export function resolveWslContextFromVscode(vscodeApi: {
  env?: { remoteName?: string };
  workspace?: {
    workspaceFile?: { authority?: string };
    workspaceFolders?: ReadonlyArray<{ uri: { authority?: string } }>;
  };
}): WslContext {
  let remoteName: string | undefined;
  let workspaceFile: { authority?: string } | undefined;
  let workspaceFolders: ReadonlyArray<{ uri: { authority?: string } }> | undefined;
  try {
    remoteName = vscodeApi.env?.remoteName;
  } catch {
    // Partial vscode test mocks may omit env
  }
  try {
    workspaceFile = vscodeApi.workspace?.workspaceFile;
    workspaceFolders = vscodeApi.workspace?.workspaceFolders;
  } catch {
    // Partial vscode test mocks may omit workspace
  }
  return resolveWslContextFromWorkspace({ remoteName, workspaceFile, workspaceFolders });
}

/**
 * Resolves the active WSL distribution name (e.g. "Ubuntu-24.04") when connected to a WSL remote window.
 */
export function resolveActiveWslDistro(): string | undefined {
  if (process.env.VITEST && !process.env.SWITCHYARD_TEST_WSL) {
    return undefined;
  }
  if (process.env.WSL_DISTRO_NAME) {
    return process.env.WSL_DISTRO_NAME;
  }
  if (process.env.SWITCHYARD_WSL_DISTRO) {
    return process.env.SWITCHYARD_WSL_DISTRO;
  }
  if (process.platform === 'win32') {
    return getWslDistrosOnWindows({ runningOnly: true })[0];
  }
  return undefined;
}
