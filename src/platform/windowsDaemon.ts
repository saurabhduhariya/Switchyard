import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { windowsPowerShell, windowsSystemExecutable } from './windowsTools';

export interface WindowsDaemonEndpoint {
  pid: number;
  port: number;
  token: string;
}

const LANGUAGE_SERVER = /^language_server(?:[_-][a-z0-9_-]+)?\.exe$/i;
const PROCESS_QUERY = `
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $procs = Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -and ($_.Name -eq 'agy.exe' -or $_.Name -like 'language_server*.exe')
  } | Where-Object {
    $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue
    $owner.ReturnValue -eq 0 -and $owner.Sid -eq $sid
  } | Sort-Object CreationDate -Descending | Select-Object Name, ProcessId, CommandLine
  ConvertTo-Json -InputObject @($procs) -Compress
`;

interface DaemonProcess {
  pid: number;
  commandLine: string;
  port?: number;
  token?: string;
}

/** Windows argv quoting. In particular, flags inside a quoted path or value are not arguments. */
function splitCommandLine(commandLine: string): string[] {
  if (/[\0\r\n]/.test(commandLine)) return [];
  const args: string[] = [];
  let arg = '';
  let inQuotes = false;
  let started = false;
  for (const part of commandLine.matchAll(/\\*"|\\+|[ \t]+|[^"\\ \t]+/g)) {
    const text = part[0];
    if (text.endsWith('"')) {
      const slashes = text.length - 1;
      arg += '\\'.repeat(Math.floor(slashes / 2));
      if (slashes % 2 === 0) inQuotes = !inQuotes;
      else arg += '"';
      started = true;
    } else if (!inQuotes && /^[ \t]/.test(text)) {
      if (started) args.push(arg);
      arg = '';
      started = false;
    } else {
      arg += text;
      started = true;
    }
  }
  if (inQuotes) return [];
  if (started) args.push(arg);
  return args;
}

// An empty value also represents an ambiguous or malformed option.
function flagValue(args: string[], flag: RegExp): string | undefined {
  let value: string | undefined;
  for (const [index, arg] of args.entries()) {
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (!flag.test(name)) continue;
    if (value !== undefined) return '';
    value = equals === -1 ? (args[index + 1] ?? '') : arg.slice(equals + 1);
  }
  return value;
}

function validPort(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 65535;
}

function parseDaemonProcess(item: unknown): DaemonProcess | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const { Name: name, ProcessId: pid, CommandLine: commandLine } = item as Record<string, unknown>;
  if (
    typeof name !== 'string' ||
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid < 1 ||
    typeof commandLine !== 'string'
  )
    return undefined;
  const [exe, ...commandArgs] = splitCommandLine(commandLine);
  if (!exe || path.win32.basename(exe).toLowerCase() !== name.toLowerCase()) return undefined;
  const endOfOptions = commandArgs.indexOf('--');
  const args = endOfOptions < 0 ? commandArgs : commandArgs.slice(0, endOfOptions);

  const hubPort = flagValue(args, /^--hub[-_]port$/i);
  const hub =
    /^agy\.exe$/i.test(name) &&
    (args[0] === 'hub' || args.includes('--hub') || hubPort !== undefined);
  const token = flagValue(args, hub ? /^--(?:csrf[_-]token|token)$/i : /^--csrf_token$/i);
  if (hub) {
    const appDataDir = flagValue(args, /^--app_data_dir$/i);
    if (appDataDir !== undefined && appDataDir.toLowerCase() !== 'antigravity') return undefined;
    if (token !== undefined && !/^[A-Za-z0-9_-]+$/.test(token)) return undefined;
  } else {
    // Some IDE releases run the legacy language server as agy.exe.
    if (!LANGUAGE_SERVER.test(name) && !/^agy\.exe$/i.test(name)) return undefined;
    if (!token || !/^[a-f0-9-]+$/i.test(token)) return undefined;
  }

  const portFlag = hub
    ? hubPort
    : flagValue(args, /^--(?:extension_server_port|server_port|port)$/i);
  const port = portFlag === undefined ? undefined : Number(portFlag);
  if (hub && portFlag !== undefined && (!/^\d+$/.test(portFlag) || !validPort(Number(portFlag))))
    return undefined;
  return {
    pid,
    commandLine,
    token,
    port: port !== undefined && validPort(port) ? port : undefined,
  };
}

function queryWindows(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const query = childProcess.execFile(
      file,
      args,
      { encoding: 'utf8', windowsHide: true, timeout },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      }
    );
    query.stdin?.end();
  });
}

async function listeningPorts(): Promise<Map<number, Set<number>>> {
  const out = await queryWindows(windowsSystemExecutable('netstat.exe'), ['-ano'], 3000);
  const byPid = new Map<number, Set<number>>();
  for (const line of out.split(/\r?\n/)) {
    // The unspecified peer identifies listeners without depending on the localized state column.
    const match = line.match(
      /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::\]):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/i
    );
    if (!match) continue;
    const port = Number(match[1]);
    const pid = Number(match[2]);
    if (!pid || !validPort(port)) continue;
    const ports = byPid.get(pid) ?? new Set<number>();
    ports.add(port);
    byPid.set(pid, ports);
  }
  return byPid;
}

function readHubToken(dirs: string[], pid: number, port: number): string | undefined {
  for (const dir of new Set(dirs)) {
    try {
      for (const file of fs.readdirSync(dir)) {
        const name = file.match(/^hub_(\d+)\.json$/i);
        if (!name) continue;
        try {
          const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as {
            pid?: number;
            httpPort?: number | string;
            csrfToken?: string;
            csrf_token?: string;
          } | null;
          if (data?.pid !== pid || (Number(name[1]) !== port && Number(data.httpPort) !== port))
            continue;
          const token = data.csrfToken ?? data.csrf_token;
          if (typeof token === 'string' && /^[A-Za-z0-9_-]+$/.test(token)) return token;
        } catch {}
      }
    } catch {}
  }
  return undefined;
}

/** Inspect current-user processes and PID-owned loopback ports before sending any RPCs. */
export async function discoverWindowsDaemon(
  daemonDirs: string[],
  probe: (endpoint: WindowsDaemonEndpoint, commandLine: string) => Promise<boolean>,
  preferred?: (commandLine: string) => boolean
): Promise<WindowsDaemonEndpoint | undefined> {
  try {
    const out = await queryWindows(
      windowsPowerShell(),
      ['-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY],
      3500
    );
    const parsed: unknown = JSON.parse(out);
    const candidates = (Array.isArray(parsed) ? parsed : [parsed])
      .map(parseDaemonProcess)
      .filter((item) => item !== undefined);
    if (candidates.length === 0) return undefined;
    if (preferred)
      candidates.sort(
        (a, b) => Number(preferred(b.commandLine)) - Number(preferred(a.commandLine))
      );

    const listeners = await listeningPorts();
    for (const { pid, port, token, commandLine } of candidates) {
      const owned = listeners.get(pid);
      if (!owned) continue;
      const ports =
        port !== undefined && owned.has(port)
          ? [port, ...[...owned].filter((p) => p !== port)]
          : [...owned];
      for (const candidate of ports) {
        const endpoint = {
          port: candidate,
          token: token ?? readHubToken(daemonDirs, pid, candidate) ?? '',
          pid,
        };
        if (await probe(endpoint, commandLine)) return endpoint;
      }
    }
  } catch {}
  return undefined;
}
