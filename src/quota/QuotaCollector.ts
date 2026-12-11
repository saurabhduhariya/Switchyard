import * as child_process from 'node:child_process';
import * as net from 'node:net';
import { extractEmailFromBuffer, formatExplicitPlanFromTier } from '../accounts/identity';
import { AccountQuotaSummary, QuotaBucket } from '../accounts/types';
import type { QuotaErrorKind, QuotaReadError } from '../shared/messages';
import { hasFiveHourWindow, isExplicitPaidPro, quotaTierFor, tierSpec } from '../shared/quotaRules';
import { readKeys } from '../db/StateDb';
import { discoverAgyHubEndpoint } from '../platform/agyDaemon';
import { isWsl, toWindowsPath } from '../platform/wsl';
import { Logger } from '../util/logger';

interface LSServerEndpoint {
  port: number;
  token: string;
}

interface QuotaBucketDto {
  bucketId?: string;
  displayName?: string;
  description?: string;
  window?: string;
  remainingFraction?: number;
  resetTime?: string;
  disabled?: boolean;
}

interface QuotaGroupDto {
  displayName?: string;
  description?: string;
  buckets?: QuotaBucketDto[];
}

interface RetrieveUserQuotaSummaryResponse {
  response?: {
    groups?: QuotaGroupDto[];
    description?: string;
  };
}

interface ClientModelConfig {
  label?: string;
  modelName?: string;
  disabled?: boolean;
  quotaInfo?: {
    remainingFraction?: number;
    resetTime?: string;
  };
}

interface GetUserStatusResponse {
  userStatus?: {
    userTier?: {
      name?: string;
      id?: string;
    };
    planStatus?: { planInfo?: { planName?: string } };
    cascadeModelConfigData?: {
      clientModelConfigs?: ClientModelConfig[];
    };
  };
}

function quotaTierName(name?: string, id?: string): string | undefined {
  return formatExplicitPlanFromTier({ name, id }) ?? (name || id);
}

function isThirdPartyModel(config: ClientModelConfig): boolean {
  return /claude|gpt/i.test(config.label || config.modelName || '');
}

function tierFromUserStatus(status?: GetUserStatusResponse['userStatus']): string | undefined {
  const planName = status?.planStatus?.planInfo?.planName;
  if (isExplicitPaidPro(planName)) return planName;
  const tier = quotaTierFor(quotaTierName(status?.userTier?.name, status?.userTier?.id), planName);
  if (tierSpec(tier)?.id !== 'pro' || isExplicitPaidPro(tier)) return tier;

  // The daemon can use g1-pro-tier for both subscriptions. A missing model list is inconclusive.
  const models = status?.cascadeModelConfigData?.clientModelConfigs?.filter(isThirdPartyModel);
  if (!models?.length) return tier;
  return models.every((model) => model.disabled === true)
    ? 'Google AI Pro (Trial)'
    : 'Google AI Pro (Paid)';
}

export type QuotaGroupId = 'gemini' | 'claudeGpt';
export type QuotaWindowId = 'weekly' | 'fiveHour';

/**
 * Which model group a RetrieveUserQuotaSummary group is. Bucket ids are checked first
 * (`gemini-weekly`, `3p-5h`), because display names are for people and change more often.
 */
export function classifyQuotaGroup(group: {
  displayName?: string;
  buckets?: Array<{ bucketId?: string }>;
}): QuotaGroupId | undefined {
  const ids = (group.buckets ?? []).map((b) => (b.bucketId ?? '').toLowerCase());
  if (ids.some((id) => id.startsWith('gemini'))) return 'gemini';
  if (ids.some((id) => id.startsWith('3p') || id.startsWith('third'))) return 'claudeGpt';
  const name = (group.displayName ?? '').toLowerCase();
  if (name.includes('gemini')) return 'gemini';
  if (name.includes('claude') || name.includes('gpt') || name.includes('3p') || name.includes('third-party')) {
    return 'claudeGpt';
  }
  return undefined;
}

/** Which window a bucket is, from its `window` field or its id. */
export function classifyQuotaWindow(bucket: { window?: string; bucketId?: string }): QuotaWindowId | undefined {
  const w = (bucket.window ?? '').toLowerCase().replace(/[\s_-]/g, '');
  const id = (bucket.bucketId ?? '').toLowerCase();
  if (w === 'weekly' || w === 'week' || w === '7d' || id.includes('weekly')) return 'weekly';
  if (w === '5h' || w === 'fivehour' || w === '5hour' || id.includes('5h')) return 'fiveHour';
  return undefined;
}

/**
 * Remaining percentage of a bucket that is present and not disabled. proto3 JSON leaves out
 * zero values, so a bucket with a reset time but no fraction has none left (0%). Without either
 * the value is unknown.
 */
function remainingPercentOf(fraction: number | undefined | null, resetTime: unknown): number | undefined {
  if (typeof fraction === 'number' && !Number.isNaN(fraction)) {
    return Math.round(fraction * 10000) / 100;
  }
  return resetTime ? 0 : undefined;
}

/** What a quota read produced: numbers, or the reason there are none. */
export interface QuotaReadResult {
  quota?: AccountQuotaSummary;
  error?: QuotaReadError;
}

/** Optional scoping constraints when querying live quota (e.g. during side-window capture). */
export interface QuotaQueryOptions {
  /** Reject any live Language Server / hub daemon whose status email conflicts with this address. */
  expectedEmail?: string;
  /** Side-window capture directory; avoids falling back to the primary window's Language Server. */
  captureDir?: string;
}

const QUOTA_ERROR_MESSAGES: Record<QuotaErrorKind, string> = {
  'no-language-server':
    "Antigravity's language server is not running yet. It starts shortly after the IDE opens.",
  'request-failed': 'The language server did not answer. It may be busy or restarting.',
  'no-data': 'No quota data is available for this account yet.',
};

/** Plain-language text for a failure. Raw error text is only ever logged, never shown. */
export function describeQuotaError(kind: QuotaErrorKind): QuotaReadError {
  return { kind, message: QUOTA_ERROR_MESSAGES[kind] };
}

/**
 * Collects model usage and quota summaries.
 * Primary: Queries the local Antigravity Language Server via loopback net.Socket IPC
 *          calling RetrieveUserQuotaSummary for exact weekly and 5h quota buckets.
 * Fallback 1: Queries GetUserStatus from Language Server.
 * Fallback 2: Reads and decodes state.vscdb protobuf payload.
 *
 * Strictly zero-telemetry, zero-external-network compliant.
 */
export class QuotaCollector {
  private cachedEndpoint?: LSServerEndpoint;

  constructor(private readonly logger?: Logger) {}

  public clearCache(): void {
    this.cachedEndpoint = undefined;
  }

  /**
   * Retrieves the current account's model quota summary.
   * Use getQuotaResult when the reason for a failure matters.
   */
  public async getQuotaSummary(
    dbPath?: string,
    options?: QuotaQueryOptions
  ): Promise<AccountQuotaSummary | undefined> {
    return (await this.getQuotaResult(dbPath, options)).quota;
  }

  /**
   * Like getQuotaSummary, but when nothing could be read it says why, so the panel can show a
   * useful message instead of empty dashes.
   */
  public async getQuotaResult(dbPath?: string, options?: QuotaQueryOptions): Promise<QuotaReadResult> {
    let error: QuotaReadError | undefined;

    try {
      const live = await this.queryLiveQuota(options);
      if (live.quota) {
        return { quota: live.quota };
      }
      error = live.error;
    } catch (err) {
      this.logger?.debug('Live quota query failed, trying database fallback:', err);
      error = describeQuotaError('request-failed');
    }

    if (dbPath) {
      try {
        const fromDb = await this.loadFromDb(dbPath);
        if (fromDb) return { quota: fromDb };
      } catch (err) {
        this.logger?.debug('Database quota fallback failed:', err);
      }
    }

    return { error: error ?? describeQuotaError('no-data') };
  }

  /**
   * Queries user quota directly from local language server via loopback net.Socket.
   */
  private async queryLiveQuota(options?: QuotaQueryOptions): Promise<QuotaReadResult> {
    const endpoint = await this.getOrDiscoverEndpoint(options);
    if (!endpoint) return { error: describeQuotaError('no-language-server') };

    try {
      return this.liveResult(await this.requestLiveQuota(endpoint));
    } catch (err) {
      this.logger?.debug('Live quota request failed, retrying discovery once:', err);
      if (!options?.expectedEmail && !options?.captureDir) {
        this.cachedEndpoint = undefined;
      }
      const retryEndpoint = await this.getOrDiscoverEndpoint(options);
      if (!retryEndpoint) return { error: describeQuotaError('no-language-server') };
      try {
        return this.liveResult(await this.requestLiveQuota(retryEndpoint));
      } catch (retryErr) {
        this.logger?.debug('Live quota retry failed:', retryErr);
        return { error: describeQuotaError('request-failed') };
      }
    }
  }

  private liveResult(quota: AccountQuotaSummary | undefined): QuotaReadResult {
    return quota ? { quota } : { error: describeQuotaError('no-data') };
  }

  private async requestLiveQuota(endpoint: LSServerEndpoint): Promise<AccountQuotaSummary | undefined> {
    let tierName: string | undefined;
    try {
      const statusRes = await this.sendConnectRpc<GetUserStatusResponse>(
        endpoint.port,
        endpoint.token,
        'GetUserStatus'
      );
      tierName = tierFromUserStatus(statusRes?.userStatus);
    } catch (err) {
      this.logger?.debug('GetUserStatus tier query error:', err);
    }

    try {
      const quotaRes = await this.sendConnectRpc<RetrieveUserQuotaSummaryResponse>(
        endpoint.port,
        endpoint.token,
        'RetrieveUserQuotaSummary'
      );
      if (quotaRes?.response?.groups && quotaRes.response.groups.length > 0) {
        return this.parseQuotaSummaryResponse(quotaRes.response, tierName, 'live');
      }
    } catch (err) {
      this.logger?.debug('RetrieveUserQuotaSummary call failed, attempting fallback to GetUserStatus:', err);
    }

    try {
      const statusRes = await this.sendConnectRpc<GetUserStatusResponse>(
        endpoint.port,
        endpoint.token,
        'GetUserStatus'
      );
      if (statusRes?.userStatus) {
        return this.parseUserStatusResponse(statusRes.userStatus, 'live');
      }
    } catch (err) {
      this.logger?.debug('Fallback GetUserStatus also failed:', err);
    }

    return undefined;
  }

  /**
   * Sends Connect-RPC HTTP/1.1 POST /exa.language_server_pb.LanguageServerService/<method>
   * using raw net.Socket to avoid high-level HTTP client libraries.
   */
  private sendConnectRpc<T>(port: number, token: string, method: string = 'RetrieveUserQuotaSummary'): Promise<T> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
        const body = '{}';
        const req = [
          `POST /exa.language_server_pb.LanguageServerService/${method} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          'Content-Type: application/json',
          'Accept: application/json',
          'Connect-Protocol-Version: 1',
          `x-codeium-csrf-token: ${token}`,
          `Content-Length: ${Buffer.byteLength(body)}`,
          'Connection: close',
          '',
          body,
        ].join('\r\n');
        socket.write(req);
      });

      let raw = '';
      socket.on('data', (chunk) => {
        raw += chunk.toString('utf8');
      });

      socket.on('end', () => {
        try {
          const res = this.parseHttpResponseBody<T>(raw);
          resolve(res);
        } catch (e) {
          reject(e);
        }
      });

      socket.on('error', reject);
      socket.setTimeout(2500, () => {
        socket.destroy();
        reject(new Error(`Language server IPC socket timeout on ${method}`));
      });
    });
  }

  /**
   * Parses HTTP response body, handling Chunked Transfer Encoding if present.
   */
  private parseHttpResponseBody<T>(raw: string): T {
    const headerEndIdx = raw.indexOf('\r\n\r\n');
    if (headerEndIdx === -1) {
      throw new Error('Malformed HTTP response: no header terminator');
    }
    const headers = raw.slice(0, headerEndIdx);
    const body = raw.slice(headerEndIdx + 4);

    if (!headers.includes('200 OK')) {
      const statusLine = headers.split('\r\n')[0];
      throw new Error(`HTTP Error from LS: ${statusLine}`);
    }

    if (headers.toLowerCase().includes('transfer-encoding: chunked')) {
      let decoded = '';
      let remaining = body;
      while (remaining.length > 0) {
        const lineEnd = remaining.indexOf('\r\n');
        if (lineEnd === -1) break;
        const sizeHex = remaining.slice(0, lineEnd).trim();
        const size = parseInt(sizeHex, 16);
        if (isNaN(size) || size === 0) break;
        const chunk = remaining.slice(lineEnd + 2, lineEnd + 2 + size);
        decoded += chunk;
        remaining = remaining.slice(lineEnd + 2 + size + 2);
      }
      return JSON.parse(decoded) as T;
    }

    return JSON.parse(body) as T;
  }

  private matchesCaptureDir(cmdLine: string | undefined, captureDir: string | undefined): boolean {
    if (!cmdLine || !captureDir) return false;
    const normCmd = cmdLine.replace(/\\/g, '/').toLowerCase();
    const candidates = [captureDir];
    if (isWsl() && captureDir.startsWith('/')) {
      const winPath = toWindowsPath(captureDir);
      if (winPath) candidates.push(winPath);
    }
    return candidates.some((c) => normCmd.includes(c.replace(/\\/g, '/').toLowerCase()));
  }

  private async probeEndpoint(
    port: number,
    token: string,
    cmdLine: string | undefined,
    options?: QuotaQueryOptions
  ): Promise<boolean> {
    const captureMatched = this.matchesCaptureDir(cmdLine, options?.captureDir);
    const expectedEmail = options?.expectedEmail?.trim().toLowerCase();

    try {
      const res = await this.sendConnectRpc<GetUserStatusResponse>(port, token, 'GetUserStatus');
      if (res && res.userStatus) {
        const returnedEmail = extractEmailFromBuffer(
          Buffer.from(JSON.stringify(res.userStatus), 'utf8')
        )?.toLowerCase();
        if (expectedEmail) {
          if (returnedEmail && returnedEmail !== expectedEmail) {
            return false;
          }
          if (!returnedEmail && options?.captureDir && !captureMatched) {
            return false;
          }
        } else if (options?.captureDir && !captureMatched) {
          return false;
        }
        return true;
      }
    } catch {}

    if ((expectedEmail || options?.captureDir) && !captureMatched) {
      return false;
    }

    try {
      const qRes = await this.sendConnectRpc<RetrieveUserQuotaSummaryResponse>(
        port,
        token,
        'RetrieveUserQuotaSummary'
      );
      if (qRes && qRes.response) {
        return true;
      }
    } catch {}

    return false;
  }

  private async findWorkingEndpointOnPorts(
    ports: number[],
    token: string,
    cmdLine: string | undefined,
    options?: QuotaQueryOptions
  ): Promise<LSServerEndpoint | undefined> {
    for (const port of ports) {
      if (await this.probeEndpoint(port, token, cmdLine, options)) {
        return { port, token };
      }
    }
    return undefined;
  }

  /**
   * Discovers the language server listening port and CSRF token.
   */
  private async getOrDiscoverEndpoint(options?: QuotaQueryOptions): Promise<LSServerEndpoint | undefined> {
    const scoped = Boolean(options?.expectedEmail || options?.captureDir);
    if (!scoped && this.cachedEndpoint) {
      return this.cachedEndpoint;
    }

    const lsEndpoint = await this.discoverEndpoint(options);
    if (lsEndpoint) {
      if (!scoped) {
        this.cachedEndpoint = lsEndpoint;
      }
      this.logger?.debug(`Discovered Language Server on port ${lsEndpoint.port}`);
      return lsEndpoint;
    }

    const hubEndpoint = await discoverAgyHubEndpoint();
    if (hubEndpoint) {
      if (!scoped || (await this.probeEndpoint(hubEndpoint.port, hubEndpoint.token, undefined, options))) {
        const endpoint = { port: hubEndpoint.port, token: hubEndpoint.token };
        if (!scoped) {
          this.cachedEndpoint = endpoint;
        }
        this.logger?.debug(`Discovered agy --hub daemon on port ${hubEndpoint.port}`);
        return endpoint;
      }
    }

    return undefined;
  }

  private async discoverEndpoint(options?: QuotaQueryOptions): Promise<LSServerEndpoint | undefined> {
    try {
      if (process.platform === 'win32') {
        const psScript = `
          $procs = Get-CimInstance Win32_Process | Where-Object { $_.Name -like '*language_server*' -or $_.Name -like '*agy*' -or ($_.CommandLine -and $_.CommandLine -like '*--csrf_token*') } | Select-Object ProcessId, CommandLine
          @($procs) | ConvertTo-Json -Compress
        `;
        const psOut = child_process.execFileSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', psScript],
          { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 3500 }
        );

        const parsed = JSON.parse(psOut.trim() || '[]');
        const items: Array<{ ProcessId?: number | string; CommandLine?: string }> = Array.isArray(parsed)
          ? parsed
          : [parsed];
        const orderedItems = [...items].reverse();
        if (options?.captureDir) {
          orderedItems.sort((a, b) => {
            const aMatch = this.matchesCaptureDir(a?.CommandLine, options.captureDir) ? 0 : 1;
            const bMatch = this.matchesCaptureDir(b?.CommandLine, options.captureDir) ? 0 : 1;
            return aMatch - bMatch;
          });
        }

        for (const item of orderedItems) {
          const cmd = item?.CommandLine;
          const pid = item?.ProcessId ? String(item.ProcessId) : undefined;
          if (!cmd || !pid) continue;

          const tokenMatch = cmd.match(/--csrf_token[=\s]+([a-f0-9-]+)/i);
          if (!tokenMatch?.[1]) continue;

          const token = tokenMatch[1];
          const ports = this.getListeningPortsForPid(pid);
          const portMatch = cmd.match(/--(?:extension_server_port|server_port|hub-port|hub_port|port)[=\s]+(\d+)/i);
          if (portMatch?.[1]) {
            const p = parseInt(portMatch[1], 10);
            if (!isNaN(p) && !ports.includes(p)) {
              ports.unshift(p);
            }
          }

          const found = await this.findWorkingEndpointOnPorts(ports, token, cmd, options);
          if (found) return found;
        }

        // Fallback on Windows: if the user's workspace is in WSL2, the language_server / agy
        // process runs inside the WSL2 Linux container (which shares 127.0.0.1 loopback with Windows!).
        if (!options?.captureDir) {
          try {
            const wslOut = child_process.execFileSync(
              'wsl.exe',
              ['-e', 'sh', '-c', 'ps aux; echo "===SS==="; ss -tlpn 2>/dev/null || true'],
              { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 3500 }
            );
            const [psPart = '', ssPart = ''] = wslOut.split('===SS===');
            const wslLines = psPart
              .split('\n')
              .filter(
                (l) =>
                  (l.includes('language_server') || l.includes('agy') || l.includes('--hub')) &&
                  l.includes('--csrf_token')
              );

            for (const line of [...wslLines].reverse()) {
              const tokenMatch = line.match(/--csrf_token[=\s]+([a-f0-9-]+)/i);
              const pidMatch = line.trim().match(/^\S+\s+(\d+)/);
              if (!tokenMatch?.[1] || !pidMatch?.[1]) continue;
              const token = tokenMatch[1];
              const pid = pidMatch[1];

              const wslPorts: number[] = [];
              const portMatch = line.match(
                /--(?:extension_server_port|server_port|hub-port|hub_port|port)[=\s]+(\d+)/i
              );
              if (portMatch?.[1]) {
                wslPorts.push(parseInt(portMatch[1], 10));
              }
              const ssRegex = new RegExp(
                `(?:127\\.0\\.0\\.1|\\[::1\\]|\\*|0\\.0\\.0\\.0):(\\d+).*?pid=${pid}\\b`,
                'g'
              );
              for (const m of ssPart.matchAll(ssRegex)) {
                if (m[1]) {
                  const p = parseInt(m[1], 10);
                  if (!wslPorts.includes(p)) wslPorts.push(p);
                }
              }

              const found = await this.findWorkingEndpointOnPorts(wslPorts, token, line, options);
              if (found) return found;
            }
          } catch {}
        }

        return undefined;
      }

      const psCmd = 'ps aux';
      const psOut = child_process.execSync(psCmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });

      const lines = psOut.split('\n');
      const lsLines = lines.filter(
        (l) => (l.includes('language_server') || l.includes('agy') || l.includes('--hub')) && l.includes('--csrf_token')
      );

      for (const line of [...lsLines].reverse()) {
        const tokenMatch = line.match(/--csrf_token[=\s]+([a-f0-9-]+)/i);
        const pidMatch = line.trim().match(/^\S+\s+(\d+)/);
        if (!tokenMatch || !pidMatch) continue;

        const token = tokenMatch[1];
        const pid = pidMatch[1];

        if (token && pid) {
          const candidatePorts: number[] = [];
          const portMatch = line.match(/--(?:extension_server_port|server_port|hub-port|hub_port|port)[=\s]+(\d+)/i);
          if (portMatch?.[1]) {
            const p = parseInt(portMatch[1], 10);
            if (!isNaN(p)) {
              candidatePorts.push(p);
            }
          }

          const direct = await this.findWorkingEndpointOnPorts(candidatePorts, token, line, options);
          if (direct) return direct;

          const ports = this.getListeningPortsForPid(pid).filter((p) => !candidatePorts.includes(p));
          const discovered = await this.findWorkingEndpointOnPorts(ports, token, line, options);
          if (discovered) return discovered;
        }
      }
    } catch (err) {
      this.logger?.debug('Process discovery error:', err);
    }
    return undefined;
  }

  private getListeningPortsForPid(pid: string): number[] {
    const ports: number[] = [];
    try {
      if (process.platform === 'linux') {
        const ssOut = child_process.execSync('ss -tlpn', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
        const regex = new RegExp(`(?:127\\.0\\.0\\.1|\\[::1\\]|\\*|0\\.0\\.0\\.0):(\\d+).*?pid=${pid}\\b`, 'g');
        for (const match of ssOut.matchAll(regex)) {
          const p = match[1];
          if (p) ports.push(parseInt(p, 10));
        }
      } else if (process.platform === 'darwin') {
        const lsofOut = child_process.execSync(`lsof -nP -p ${pid} -iTCP -sTCP:LISTEN`, {
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore'],
        });
        for (const match of lsofOut.matchAll(/127\.0\.0\.1:(\d+)/g)) {
          const p = match[1];
          if (p) ports.push(parseInt(p, 10));
        }
      } else if (process.platform === 'win32') {
        const netstatOut = child_process.execSync('netstat -ano -p tcp', {
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
          timeout: 3000,
        });
        const lines = netstatOut.split('\n');
        for (const line of lines) {
          if (!line.includes('LISTENING')) continue;
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 5 && parts[parts.length - 1] === String(pid)) {
            const localAddr = parts[1];
            const portMatch = localAddr?.match(/:(\d+)$/);
            if (portMatch && portMatch[1]) {
              const portNum = parseInt(portMatch[1], 10);
              if (!isNaN(portNum) && !ports.includes(portNum)) {
                ports.push(portNum);
              }
            }
          }
        }
      }
    } catch {}
    return ports;
  }

  private toBucket(dto?: QuotaBucketDto): QuotaBucket | undefined {
    if (!dto) return undefined;
    const disabled = dto.disabled === true;
    const remainingFraction = typeof dto.remainingFraction === 'number' ? dto.remainingFraction : undefined;
    const remainingPercent = disabled
      ? remainingFraction !== undefined
        ? Math.round(remainingFraction * 10000) / 100
        : undefined
      : remainingPercentOf(remainingFraction, dto.resetTime);
    return {
      remainingFraction: remainingFraction ?? (remainingPercent === 0 ? 0 : undefined),
      remainingPercent,
      resetTime: dto.resetTime,
      disabled,
    };
  }

  /** Names this collector already logged as unrecognised, so each is logged once per session. */
  private readonly loggedUnknown = new Set<string>();

  private logUnknownOnce(kind: string, value: string | undefined): void {
    const key = `${kind}:${value ?? ''}`;
    if (this.loggedUnknown.has(key)) return;
    this.loggedUnknown.add(key);
    this.logger?.debug(`Unrecognised quota ${kind} "${value ?? ''}"; it is ignored`);
  }

  /** Of several buckets for the same window, the one that runs out first (enabled ones preferred). */
  private pickLowest(dtos: QuotaBucketDto[]): QuotaBucketDto | undefined {
    const enabled = dtos.filter((d) => d.disabled !== true);
    const pool = enabled.length > 0 ? enabled : dtos;
    let best: QuotaBucketDto | undefined;
    let bestPct = Infinity;
    for (const d of pool) {
      const pct = remainingPercentOf(d.remainingFraction, d.resetTime) ?? Infinity;
      if (best === undefined || pct < bestPct) {
        best = d;
        bestPct = pct;
      }
    }
    return best;
  }

  /**
   * Transforms RetrieveUserQuotaSummary response into AccountQuotaSummary.
   */
  private parseQuotaSummaryResponse(
    quotaData: NonNullable<RetrieveUserQuotaSummaryResponse['response']>,
    rawTierName?: string,
    source: 'live' | 'vscdb' = 'live'
  ): AccountQuotaSummary {
    let tierName = rawTierName || 'Antigravity Quota';
    if (!tierName.toLowerCase().includes('quota')) {
      tierName = `${tierName} Quota`;
    }

    const groups = quotaData.groups || [];
    const keys = groups.map((g) => classifyQuotaGroup(g));
    if (tierSpec(tierName)?.id === 'pro' && !isExplicitPaidPro(tierName) && groups.some((group, index) =>
      keys[index] === 'claudeGpt' && group.buckets?.some((bucket) =>
        !bucket.disabled && remainingPercentOf(bucket.remainingFraction, bucket.resetTime) !== undefined
      )
    )) {
      tierName = 'Google AI Pro (Paid) Quota';
    }
    // Exactly two groups with one recognised: the other one is the remaining group.
    if (groups.length === 2 && keys.filter(Boolean).length === 1) {
      const known = keys.find(Boolean);
      const other: QuotaGroupId = known === 'gemini' ? 'claudeGpt' : 'gemini';
      for (let i = 0; i < keys.length; i++) if (!keys[i]) keys[i] = other;
    }

    // Every bucket per group and window; when several groups map to one key, the lowest wins.
    const found: Record<QuotaGroupId, Record<QuotaWindowId, QuotaBucketDto[]>> = {
      gemini: { weekly: [], fiveHour: [] },
      claudeGpt: { weekly: [], fiveHour: [] },
    };
    groups.forEach((g, i) => {
      const key = keys[i];
      if (!key) {
        this.logUnknownOnce('group', g.displayName);
        return;
      }
      for (const b of g.buckets ?? []) {
        const window = classifyQuotaWindow(b);
        if (!window) {
          this.logUnknownOnce('window', b.window ?? b.bucketId);
          continue;
        }
        found[key][window].push(b);
      }
    });

    const geminiWeekly = this.toBucket(this.pickLowest(found.gemini.weekly));
    const gemini5h = this.toBucket(this.pickLowest(found.gemini.fiveHour));
    const claudeWeekly = this.toBucket(this.pickLowest(found.claudeGpt.weekly));
    const claude5h = this.toBucket(this.pickLowest(found.claudeGpt.fiveHour));

    return {
      tierName,
      gemini: {
        name: 'Gemini',
        weekly: geminiWeekly,
        fiveHour: gemini5h,
        weeklyRemaining: geminiWeekly?.remainingPercent,
        weeklyResetTime: geminiWeekly?.resetTime,
        rolling5hRemaining: gemini5h?.disabled ? undefined : gemini5h?.remainingPercent,
        rolling5hResetTime: gemini5h?.disabled ? undefined : gemini5h?.resetTime,
      },
      claudeGpt: {
        name: 'Claude + GPT',
        weekly: claudeWeekly,
        fiveHour: claude5h,
        // Missing group means unknown, never 0% (which would show a red "Low" bar for no reason).
        weeklyRemaining: claudeWeekly?.disabled ? undefined : claudeWeekly?.remainingPercent,
        weeklyResetTime: claudeWeekly?.resetTime,
        rolling5hRemaining: claude5h?.disabled ? undefined : claude5h?.remainingPercent,
        rolling5hResetTime: claude5h?.disabled ? undefined : claude5h?.resetTime,
      },
      updatedAt: Date.now(),
      source,
    };
  }

  /**
   * Transforms GetUserStatus into AccountQuotaSummary matching the UI requirements.
   */
  private parseUserStatusResponse(
    userStatus: NonNullable<GetUserStatusResponse['userStatus']>,
    source: 'live' | 'vscdb'
  ): AccountQuotaSummary {
    let tierName = tierFromUserStatus(userStatus) || 'Antigravity Quota';
    if (!tierName.toLowerCase().includes('quota')) {
      tierName = `${tierName} Quota`;
    }

    const configs = userStatus.cascadeModelConfigData?.clientModelConfigs || [];
    const isGemini = (c: ClientModelConfig) => (c.label ?? c.modelName ?? '').toLowerCase().includes('gemini');
    // All models in a group share one pool, so the lowest one is the group's value. Picking the
    // first match would follow whichever model happens to be listed first (and models get removed).
    const lowestOf = (match: (c: ClientModelConfig) => boolean): ClientModelConfig | undefined => {
      let best: ClientModelConfig | undefined;
      let bestPct = Infinity;
      for (const c of configs) {
        if (c.disabled || !match(c)) continue;
        const pct = remainingPercentOf(c.quotaInfo?.remainingFraction, c.quotaInfo?.resetTime);
        if (pct === undefined) continue;
        if (pct < bestPct) {
          best = c;
          bestPct = pct;
        }
      }
      return best;
    };

    const geminiConfig = lowestOf(isGemini);
    const claudeGptConfig = lowestOf(isThirdPartyModel);

    const geminiRemaining = geminiConfig
      ? remainingPercentOf(geminiConfig.quotaInfo?.remainingFraction, geminiConfig.quotaInfo?.resetTime)
      : undefined;

    // A Claude/GPT config with a reset time but no fraction has none left (proto3 drops 0).
    // No Claude/GPT config at all means unknown, not 0%.
    const claudeGptRemaining = claudeGptConfig
      ? remainingPercentOf(claudeGptConfig.quotaInfo?.remainingFraction, claudeGptConfig.quotaInfo?.resetTime)
      : undefined;

    // GetUserStatus gives one number per model, not one per window. It is shown as the weekly
    // value only; copying it into a 5-hour bucket would invent a reading. Tiers without a 5-hour
    // window keep an explicit disabled bucket.
    const has5h = hasFiveHourWindow(tierName);
    const geminiWeeklyBucket = {
      remainingPercent: geminiRemaining,
      resetTime: geminiConfig?.quotaInfo?.resetTime,
      disabled: false,
    };
    const gemini5hBucket: QuotaBucket | undefined = has5h ? undefined : { disabled: true };
    const claudeWeeklyBucket: QuotaBucket | undefined = claudeGptConfig
      ? {
          remainingPercent: claudeGptRemaining,
          resetTime: claudeGptConfig.quotaInfo?.resetTime,
          disabled: false,
        }
      : undefined;
    const claude5hBucket = {
      disabled: true,
    };

    return {
      tierName,
      gemini: {
        name: 'Gemini',
        weekly: geminiWeeklyBucket,
        fiveHour: gemini5hBucket,
        weeklyRemaining: geminiRemaining,
        weeklyResetTime: geminiConfig?.quotaInfo?.resetTime,
        rolling5hRemaining: undefined,
        rolling5hResetTime: undefined,
      },
      claudeGpt: {
        name: 'Claude + GPT',
        weekly: claudeWeeklyBucket,
        fiveHour: claude5hBucket,
        weeklyRemaining: claudeGptRemaining,
        weeklyResetTime: claudeGptConfig?.quotaInfo?.resetTime,
        rolling5hRemaining: undefined,
        rolling5hResetTime: undefined,
      },
      updatedAt: Date.now(),
      source,
    };
  }

  /**
   * Database fallback: Decodes antigravityUnifiedStateSync.userStatus from state.vscdb
   */
  private async loadFromDb(dbPath: string): Promise<AccountQuotaSummary | undefined> {
    const keys = await readKeys(dbPath, ['antigravityUnifiedStateSync.userStatus']);
    const val = keys['antigravityUnifiedStateSync.userStatus'];
    if (!val) return undefined;

    try {
      const raw = Buffer.from(val, 'base64');
      const match = raw.toString('latin1').match(/userStatusSentinelKey[\s\S]{1,20}?([A-Za-z0-9+/=]{40,})/);
      const innerStr = match?.[1];
      if (!innerStr) return undefined;

      const inner = Buffer.from(innerStr, 'base64');
      let offset = 0;
      let field33: Buffer | undefined;
      let field36: Buffer | undefined;

      while (offset < inner.length) {
        const { fieldNum, wireType, nextOffset } = this.readVarintKey(inner, offset);
        offset = nextOffset;
        if (wireType === 2) {
          const { length, nextOffset: dataOffset } = this.readVarint(inner, offset);
          offset = dataOffset;
          const subdata = inner.subarray(offset, offset + length);
          offset += length;
          if (fieldNum === 33) {
            field33 = subdata;
          } else if (fieldNum === 36) {
            field36 = subdata;
          }
          if (field33 && field36) break;
        } else if (wireType === 0) {
          const { nextOffset: no } = this.readVarint(inner, offset);
          offset = no;
        } else if (wireType === 1) {
          offset += 8;
        } else if (wireType === 5) {
          offset += 4;
        }
      }

      if (!field33) return undefined;

      let tierName = 'Antigravity Quota';
      if (field36) {
        let sOffset = 0;
        let tName: string | undefined;
        let tId: string | undefined;
        while (sOffset < field36.length) {
          const { fieldNum: fn, wireType: wt, nextOffset: sNxt } = this.readVarintKey(field36, sOffset);
          sOffset = sNxt;
          if (wt === 2) {
            const { length: sLen, nextOffset: sDOff } = this.readVarint(field36, sOffset);
            sOffset = sDOff;
            const sub = field36.subarray(sOffset, sOffset + sLen);
            sOffset += sLen;
            if (fn === 1) tId = sub.toString('utf8');
            else if (fn === 2) tName = sub.toString('utf8');
          } else if (wt === 0) {
            const { nextOffset: no } = this.readVarint(field36, sOffset);
            sOffset = no;
          } else if (wt === 1) sOffset += 8;
          else if (wt === 5) sOffset += 4;
        }
        tierName = quotaTierName(tName, tId === 'free-tier' || tId === 'starter-tier' ? 'Antigravity Starter Quota' : tId) ?? tierName;
      }

      let geminiRemaining: number | undefined;
      let geminiResetTime: string | undefined;
      let claudeRemaining: number | undefined;
      let claudeResetTime: string | undefined;
      let claudeFound = false;

      let j = 0;
      while (j < field33.length) {
        const { fieldNum: fn, wireType: w, nextOffset: nxt } = this.readVarintKey(field33, j);
        j = nxt;
        if (w === 2) {
          const { length: l, nextOffset: dl } = this.readVarint(field33, j);
          j = dl;
          const cfg = field33.subarray(j, j + l);
          j += l;

          if (fn === 1) {
            const { label, fraction, resetSec } = this.parseModelConfigSubmessage(cfg);
            if (label && label.toLowerCase().includes('gemini') && fraction !== undefined && geminiRemaining === undefined) {
              geminiRemaining = Math.round(fraction * 10000) / 100;
              if (resetSec) {
                geminiResetTime = new Date(resetSec * 1000).toISOString();
              }
            } else if (label && (label.toLowerCase().includes('claude') || label.toLowerCase().includes('gpt')) && resetSec && !claudeFound) {
              claudeFound = true;
              claudeResetTime = new Date(resetSec * 1000).toISOString();
              // proto3 drops a 0 float, so a config with a reset time but no fraction has none left.
              claudeRemaining = remainingPercentOf(fraction, claudeResetTime);
            }
          }
        } else if (w === 0) {
          const { nextOffset: no } = this.readVarint(field33, j);
          j = no;
        } else if (w === 1) j += 8;
        else if (w === 5) j += 4;
      }

      // Like GetUserStatus: one number per model, shown as the weekly value only. A value that
      // could not be decoded is unknown; it is never filled in as 100% or 0%.
      const has5h = hasFiveHourWindow(tierName);
      return {
        tierName,
        gemini: {
          name: 'Gemini',
          weekly:
            geminiRemaining !== undefined || geminiResetTime
              ? { remainingPercent: geminiRemaining, resetTime: geminiResetTime, disabled: false }
              : undefined,
          fiveHour: has5h ? undefined : { disabled: true },
          weeklyRemaining: geminiRemaining,
          weeklyResetTime: geminiResetTime,
          rolling5hRemaining: undefined,
          rolling5hResetTime: undefined,
        },
        claudeGpt: {
          name: 'Claude + GPT',
          weekly: claudeFound
            ? { remainingPercent: claudeRemaining, resetTime: claudeResetTime, disabled: false }
            : undefined,
          fiveHour: {
            disabled: true,
          },
          weeklyRemaining: claudeRemaining,
          weeklyResetTime: claudeResetTime,
          rolling5hRemaining: undefined,
          rolling5hResetTime: undefined,
        },
        updatedAt: Date.now(),
        source: 'vscdb',
      };
    } catch (e) {
      this.logger?.debug('Failed to decode protobuf userStatus:', e);
      return undefined;
    }
  }

  private readVarint(buf: Buffer, offset: number): { value: number; length: number; nextOffset: number } {
    let value = 0;
    let shift = 0;
    let i = offset;
    while (i < buf.length) {
      const b = buf[i++];
      if (b === undefined) break;
      value |= (b & 0x7f) << shift;
      shift += 7;
      if (!(b & 0x80)) break;
    }
    return { value, length: value, nextOffset: i };
  }

  private readVarintKey(buf: Buffer, offset: number): { fieldNum: number; wireType: number; nextOffset: number } {
    const { value: key, nextOffset } = this.readVarint(buf, offset);
    return { fieldNum: key >> 3, wireType: key & 0x7, nextOffset };
  }

  private parseModelConfigSubmessage(cfg: Buffer): { label?: string; fraction?: number; resetSec?: number } {
    let label: string | undefined;
    let fraction: number | undefined;
    let resetSec: number | undefined;

    let ci = 0;
    while (ci < cfg.length) {
      const { fieldNum: cfn, wireType: cw, nextOffset: cnxt } = this.readVarintKey(cfg, ci);
      ci = cnxt;
      if (cw === 2) {
        const { length: cl, nextOffset: cdl } = this.readVarint(cfg, ci);
        ci = cdl;
        const sub = cfg.subarray(ci, ci + cl);
        ci += cl;
        if (cfn === 1) {
          label = sub.toString('utf8');
        } else if (cfn === 15) {
          let qi = 0;
          while (qi < sub.length) {
            const { wireType: qw, nextOffset: qnxt } = this.readVarintKey(sub, qi);
            qi = qnxt;
            if (qw === 5) {
              fraction = sub.readFloatLE(qi);
              qi += 4;
            } else if (qw === 2) {
              const { length: ql, nextOffset: qdl } = this.readVarint(sub, qi);
              qi = qdl;
              const rsub = sub.subarray(qi, qi + ql);
              qi += ql;
              const firstByte = rsub[0];
              if (rsub.length >= 2 && firstByte !== undefined && firstByte >> 3 === 1) {
                const { value: sec } = this.readVarint(rsub, 1);
                resetSec = sec;
              }
            } else if (qw === 0) {
              const { nextOffset: qno } = this.readVarint(sub, qi);
              qi = qno;
            } else if (qw === 1) qi += 8;
          }
        }
      } else if (cw === 0) {
        const { nextOffset: cno } = this.readVarint(cfg, ci);
        ci = cno;
      } else if (cw === 1) ci += 8;
      else if (cw === 5) ci += 4;
    }

    return { label, fraction, resetSec };
  }
}
