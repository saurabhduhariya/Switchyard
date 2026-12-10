/**
 * Shared quota formatting and tier-label helpers used across extension host and webview.
 */

function formatResetDuration(resetTimeStr: string | undefined, now: number, prefix: string, expiredText: string, emptyText: string): string {
  if (!resetTimeStr) return emptyText;
  const target = Date.parse(resetTimeStr);
  if (Number.isNaN(target)) return emptyText;

  const diff = target - now;
  if (diff <= 0) return expiredText;

  const totalSeconds = Math.floor(diff / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);

  if (days > 0) return `${prefix}${days}d ${hours}h`;
  if (hours > 0) return `${prefix}${hours}h ${minutes}m`;
  if (minutes > 0) return `${prefix}${minutes}m`;
  return `${prefix}< 1m`;
}

export function formatCountdown(resetTimeStr?: string, now: number = Date.now()): string {
  return formatResetDuration(resetTimeStr, now, 'Resets in ', 'Quota Reset', 'Resets in -');
}

export function formatResetShort(resetTimeStr?: string, now: number = Date.now()): string {
  return formatResetDuration(resetTimeStr, now, '', 'Reset', '—');
}

/** Quota data older than this is probably out of date for accounts that are not live. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** A reading of the signed-in account counts as "Live" for this long. Detection reads quota every few seconds. */
export const LIVE_FOR_MS = 2 * 60 * 1000;

export function isStale(updatedAt?: number, now: number = Date.now()): boolean {
  if (!updatedAt) return false;
  return now - updatedAt > STALE_AFTER_MS;
}

export interface QuotaFreshness {
  /** Short label for the card's meta row, e.g. "Live", "Updated 7m ago", "Checked 3h ago". */
  text: string;
  /** Full sentence for a tooltip. */
  detail: string;
  /** Old enough that the numbers are probably wrong. */
  stale: boolean;
  /** Not a fresh live read of the signed-in account (shown with a warning style). */
  warn: boolean;
}

/**
 * How fresh an account's quota numbers are, worded the same way everywhere (cards, status bar).
 * - No quota: "No reading yet".
 * - Signed-in account, live read under 2 minutes old and reads are working: "Live".
 * - Signed-in account otherwise: "Updated 7m ago", plus "(from IDE database)" or "(refresh failing)".
 * - Other accounts: "Checked 3h ago"; stale after 24 hours.
 */
export function describeQuotaFreshness(
  quota: { updatedAt?: number; source?: string } | undefined,
  opts: { isActive: boolean; readFailing?: boolean; now?: number }
): QuotaFreshness {
  const now = opts.now ?? Date.now();
  if (!quota?.updatedAt || !Number.isFinite(quota.updatedAt)) {
    return {
      text: 'No reading yet',
      detail: opts.isActive
        ? 'Switchyard has not read this account\u2019s quota yet.'
        : 'No quota yet. Switch to this account to load it.',
      stale: false,
      warn: opts.isActive && opts.readFailing === true,
    };
  }

  const age = formatCompactAge(quota.updatedAt, false, now);
  const ageLower = age === 'Just now' ? 'just now' : age;
  const stale = isStale(quota.updatedAt, now);

  if (!opts.isActive) {
    return {
      text: `Checked ${ageLower}`,
      detail: stale
        ? `Quota checked ${ageLower}. It may be out of date; switch to this account to refresh it.`
        : `Quota checked ${ageLower}.`,
      stale,
      warn: stale,
    };
  }

  const elapsed = now - quota.updatedAt;
  const fresh = elapsed >= 0 && elapsed < LIVE_FOR_MS;
  const fromDb = quota.source === 'vscdb';
  if (quota.source === 'live' && fresh && !opts.readFailing) {
    return { text: 'Live', detail: `Read from Antigravity ${ageLower}.`, stale: false, warn: false };
  }

  const notes: string[] = [];
  if (fromDb) notes.push('from IDE database');
  if (opts.readFailing) notes.push('refresh failing');
  const reasons: string[] = [];
  if (fromDb) reasons.push('Antigravity\u2019s language server did not answer, so these numbers come from the IDE database and may be older.');
  if (opts.readFailing) reasons.push('Reading the latest quota is failing right now.');
  return {
    text: `Updated ${ageLower}${notes.length ? ` (${notes.join(', ')})` : ''}`,
    detail: [`Quota updated ${ageLower}.`, ...reasons].join(' '),
    stale,
    warn: fromDb || opts.readFailing === true || stale,
  };
}

export function formatCompactAge(ts?: number, isLive = false, now: number = Date.now()): string {
  if (isLive) return 'Live';
  if (!ts) return 'Unknown';

  const diff = now - ts;
  if (diff < 60_000) return 'Just now';

  const totalMinutes = Math.floor(diff / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const mins = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h ago` : `${days}d ago`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m ago` : `${hours}h ago`;
  }
  return `${mins}m ago`;
}

export function formatPercentShort(val?: number): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '-';
  if (val > 0 && val < 1) return '<1%';
  if (val > 99 && val < 100) return '99%';
  return `${Math.round(val)}%`;
}

export function formatPercentage(val?: number): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '-';
  return Number.isInteger(val) ? `${val}%` : `${val.toFixed(2)}%`;
}

export function shortTierName(tierName?: string): string {
  if (!tierName) return 'Quota';
  const short = tierName
    .replace(/^Antigravity\s+/i, '')
    .replace(/\s+Quota$/i, '')
    .trim();
  return short || tierName;
}

/** Compact badge label for minimal status bar mode (e.g. "Google AI Pro Quota" -> "Pro"). */
export function compactTierBadge(tierName?: string): string | undefined {
  if (!tierName) return undefined;
  const trimmed = tierName.trim();
  if (!trimmed) return undefined;
  const short = shortTierName(trimmed);
  if (short === 'Quota') return undefined;
  const withoutBrand = short
    .replace(/^Google\s+AI\s+/i, '')
    .replace(/^AI\s+/i, '')
    .trim();
  return withoutBrand || short;
}

/** Formats time-to-exhaustion cleanly (e.g. "~2.1h left", "~35m left"). */
export function formatTteShort(minutes: number | null | undefined, includeLeft = true): string | undefined {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes) || minutes < 0) {
    return undefined;
  }
  const suffix = includeLeft ? ' left' : '';
  if (minutes < 60) {
    return `~${Math.round(minutes)}m${suffix}`;
  }
  const hours = Math.round((minutes / 60) * 10) / 10;
  const hoursText = Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
  return `~${hoursText}h${suffix}`;
}

const PACING_LABELS: Record<string, string> = {
  'gemini.fiveHour': 'Gemini 5h',
  'claudeGpt.fiveHour': 'Claude + GPT 5h',
  'gemini.weekly': 'Gemini weekly',
  'claudeGpt.weekly': 'Claude + GPT weekly',
};

export function formatPacingBucketLabel(bucket: string): string {
  return PACING_LABELS[bucket] ?? bucket;
}

/** Formats a cooldown/throttle delay in seconds cleanly as "~35s" or "~2m". */
export function formatDelayShort(seconds: number | undefined): string | undefined {
  if (seconds === undefined || Number.isNaN(seconds) || seconds <= 0) return undefined;
  if (seconds < 60) return `~${Math.round(seconds)}s`;
  const mins = Math.max(1, Math.round(seconds / 60));
  return `~${mins}m`;
}


