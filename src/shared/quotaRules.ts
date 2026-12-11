import type { AccountQuotaSummary, ModelQuotaGroup } from './messages';
import { toBucket } from './quotaEstimate';

/**
 * The one definition of "low" used everywhere (panel bars and chip, status bar, suggestions,
 * account cycling, reset notifications). See `quotaLevel`.
 */
/** At or below this remaining percentage a bucket is low: red bar, "Low" chip, status bar warning. */
export const LOW_QUOTA_PERCENT = 10;

/** At or below this (and above LOW_QUOTA_PERCENT) a bucket is amber. Above it, the bucket is healthy. */
export const WARN_QUOTA_PERCENT = 25;

/**
 * - `empty`: 0% or less left.
 * - `low`: above 0%, up to LOW_QUOTA_PERCENT.
 * - `warn`: above LOW_QUOTA_PERCENT, up to WARN_QUOTA_PERCENT.
 * - `ok`: above WARN_QUOTA_PERCENT (healthy).
 * - `unknown`: no number.
 */
export type QuotaLevel = 'unknown' | 'empty' | 'low' | 'warn' | 'ok';

export function quotaLevel(remainingPercent?: number | null): QuotaLevel {
  if (remainingPercent === undefined || remainingPercent === null || Number.isNaN(remainingPercent)) {
    return 'unknown';
  }
  if (remainingPercent <= 0) return 'empty';
  if (remainingPercent <= LOW_QUOTA_PERCENT) return 'low';
  if (remainingPercent <= WARN_QUOTA_PERCENT) return 'warn';
  return 'ok';
}

/** True for `low` and `empty`: the bucket is running out. */
export function isLowQuota(remainingPercent?: number | null): boolean {
  const level = quotaLevel(remainingPercent);
  return level === 'low' || level === 'empty';
}

export type TierId = 'starter' | 'plus' | 'proTrial' | 'ultra' | 'pro';

/** Which quota windows exist for a tier. A window that does not exist is never shown or compared. */
export interface QuotaWindows {
  weekly: boolean;
  fiveHour: boolean;
}

export interface TierSpec {
  id: TierId;
  /** Friendly name, for documentation and tests. */
  label: string;
  /** Matches tier names ("Google AI Pro Quota") and raw ids ("g1-pro-tier"). Never use the g flag. */
  match: RegExp;
  windows: QuotaWindows;
  claudeGpt?: false;
}

const PAID_PRO = /\bpro\b(?:\s+\(?paid\b|.*\b(?:device[- ]trial|eligible premium device)\b)/i;

/**
 * The known tiers and the quota windows each one has. To support a new tier, or to change which
 * windows a tier has, edit this table; everything else (panel, notifications, hints, compatibility
 * checks) follows from it.
 *
 * Specific Pro trial labels must match before the generic Pro and Free entries.
 * Tiers that are not listed get both windows (see DEFAULT_WINDOWS).
 */
export const TIERS: readonly TierSpec[] = [
  {
    id: 'pro',
    label: 'Google AI Pro (Paid)',
    match: PAID_PRO,
    windows: { weekly: true, fiveHour: true },
  },
  {
    id: 'proTrial',
    label: 'Google AI Pro (Trial)',
    match: /\bpro(?:-tier)?[-\s]+\(?(?:trial|free trial)\b/i,
    windows: { weekly: true, fiveHour: true },
    claudeGpt: false,
  },
  {
    id: 'plus',
    label: 'Google AI Plus',
    match: /\b(?:google ai plus|ai plus|g1-plus-tier|plus-tier|free\s*&\s*plus)\b|^plus(?: quota)?$/i,
    windows: { weekly: true, fiveHour: false },
    claudeGpt: false,
  },
  {
    id: 'starter',
    label: 'Antigravity Starter',
    match: /\b(starter|free)\b|starter-tier|free-tier/i,
    windows: { weekly: true, fiveHour: false },
    claudeGpt: false,
  },
  {
    id: 'ultra',
    label: 'Google AI Ultra',
    match: /\bultra\b|g1-ultra/i,
    windows: { weekly: true, fiveHour: true },
  },
  {
    id: 'pro',
    label: 'Google AI Pro',
    match: /\bpro\b|g1-pro/i,
    windows: { weekly: true, fiveHour: true },
  },
];

/** Used for tiers that are not in the table (for example a generic "Antigravity Quota"). */
export const DEFAULT_WINDOWS: QuotaWindows = { weekly: true, fiveHour: true };

/** The first table entry that matches this tier name or plan, if any. */
export function tierSpec(tierOrPlan?: string): TierSpec | undefined {
  if (!tierOrPlan) return undefined;
  return TIERS.find((t) => t.match.test(tierOrPlan));
}

/** Which quota windows exist for this tier. */
export function windowsForTier(tierOrPlan?: string): QuotaWindows {
  return tierSpec(tierOrPlan)?.windows ?? DEFAULT_WINDOWS;
}

/** Saved accounts can still say "Google AI Pro" from before trials were distinguished. */
export function quotaTierFor(plan?: string, reportedTier?: string): string | undefined {
  const saved = tierSpec(plan);
  const reported = tierSpec(reportedTier);
  if (saved?.id === 'starter' && reported?.id === 'plus') return reportedTier;
  if (saved?.id === 'pro' && !isExplicitPaidPro(plan) && isExplicitPaidPro(reportedTier)) return reportedTier;
  if (saved?.claudeGpt === false) return plan;
  if (reported?.claudeGpt === false && (
    !saved || (saved.id === 'pro' && reported.id === 'proTrial' && !isExplicitPaidPro(plan))
  )) return reportedTier;
  return plan || reportedTier;
}

export function isExplicitPaidPro(tier?: string): boolean {
  return PAID_PRO.test(tier ?? '');
}

export function hasClaudeGptQuota(tierOrPlan?: string): boolean {
  return tierSpec(tierOrPlan)?.claudeGpt !== false;
}

/**
 * The Starter (free) tier has a weekly quota only; there is no rolling 5-hour window.
 * Matches the names the extension produces ("Antigravity Starter Quota") and the raw ids.
 */
export function isStarterTier(tierName?: string): boolean {
  return tierSpec(tierName)?.id === 'starter';
}

export function hasFiveHourWindow(tierName?: string): boolean {
  return windowsForTier(tierName).fiveHour;
}

/**
 * Detects whether a tier name or plan represents Google AI Ultra.
 */
export function isUltraTier(tierOrPlan?: string): boolean {
  return tierSpec(tierOrPlan)?.id === 'ultra';
}

/**
 * Detects whether a tier name or plan represents Google AI Pro.
 */
export function isProTier(tierOrPlan?: string): boolean {
  return tierSpec(tierOrPlan)?.id === 'pro';
}

/**
 * Validates whether an incoming quota payload is compatible with an account's plan.
 * Protects against cross-account contamination when switching between Starter, Pro, Ultra, and other plans.
 */
export function isPlanTierCompatible(plan: string | undefined, quota: AccountQuotaSummary): boolean {
  if (!plan) return true;
  const tierName = quota.tierName;
  const saved = tierSpec(plan);
  const reported = tierSpec(tierName);
  if (saved?.id === 'proTrial') {
    return !reported || reported.id === 'proTrial' || (reported.id === 'pro' && !isExplicitPaidPro(tierName));
  }
  if (reported?.id === 'proTrial' && saved) {
    return quotaTierFor(plan, tierName) === tierName;
  }
  if (reported?.id === 'plus' && saved && saved.claudeGpt !== false) return false;

  // The hub can report a third-party bucket even for a weekly Gemini-only plan.
  if (saved?.id === 'starter' || saved?.id === 'plus') {
    const reportedWeeklyOnly = reported?.id === 'starter' || reported?.id === 'plus';
    if (tierName && !reportedWeeklyOnly && (reported || saved.id === 'starter')) return false;
    if (readGroup('gemini', quota.gemini, DEFAULT_WINDOWS).some((bucket) => bucket.window === 'fiveHour')) return false;
    const hasActiveClaude5h = Boolean(quota.claudeGpt?.fiveHour && !quota.claudeGpt.fiveHour.disabled);
    return !hasActiveClaude5h || reportedWeeklyOnly || saved.id === 'plus';
  }

  // Paid accounts cannot use a degraded Starter quota without an active 5-hour window.
  if (reported?.id === 'starter' && (!quota.gemini?.fiveHour || quota.gemini.fiveHour.disabled)) {
    return false;
  }

  if (saved?.id === 'ultra') return reported?.id !== 'pro';
  if (saved?.id === 'pro') return reported?.id !== 'ultra';
  return true;
}

export type QuotaGroupKey = 'gemini' | 'claudeGpt';
export type QuotaWindowKey = 'weekly' | 'fiveHour';

/** One quota bucket in a normalised, easy-to-compare form. */
export interface BucketReading {
  group: QuotaGroupKey;
  window: QuotaWindowKey;
  /** "Gemini weekly", "Claude + GPT 5h" */
  label: string;
  /** Remaining percentage 0-100, undefined when unknown. */
  percent?: number;
  resetTime?: string;
  estimated?: boolean;
}

const GROUP_LABEL: Record<QuotaGroupKey, string> = {
  gemini: 'Gemini',
  claudeGpt: 'Claude + GPT',
};

const WINDOW_LABEL: Record<QuotaWindowKey, string> = {
  weekly: 'weekly',
  fiveHour: '5h',
};

export function bucketLabel(group: QuotaGroupKey, window: QuotaWindowKey): string {
  return `${GROUP_LABEL[group]} ${WINDOW_LABEL[window]}`;
}

function readGroup(
  key: QuotaGroupKey,
  group: ModelQuotaGroup | undefined,
  windows: QuotaWindows
): BucketReading[] {
  if (!group) return [];
  const out: BucketReading[] = [];
  const wanted: Array<[QuotaWindowKey, ReturnType<typeof toBucket>]> = [];
  if (windows.weekly) {
    wanted.push(['weekly', toBucket(group.weekly, group.weeklyRemaining, group.weeklyResetTime)]);
  }
  if (windows.fiveHour) {
    wanted.push(['fiveHour', toBucket(group.fiveHour, group.rolling5hRemaining, group.rolling5hResetTime)]);
  }
  for (const [window, bucket] of wanted) {
    if (!bucket || bucket.disabled) continue;
    const percent =
      bucket.remainingPercent ??
      (bucket.remainingFraction !== undefined ? bucket.remainingFraction * 100 : undefined);
    out.push({
      group: key,
      window,
      label: bucketLabel(key, window),
      percent,
      resetTime: bucket.resetTime,
      estimated: bucket.estimated === true,
    });
  }
  return out;
}

/** All usable buckets of a quota summary. Windows the tier does not have (e.g. 5h on Starter) are never listed. */
export function readBuckets(quota: AccountQuotaSummary | undefined, tierOrPlan?: string): BucketReading[] {
  if (!quota) return [];
  const effectiveTier = quotaTierFor(tierOrPlan, quota.tierName);
  const windows = windowsForTier(effectiveTier);
  return [
    ...readGroup('gemini', quota.gemini, windows),
    ...(hasClaudeGptQuota(effectiveTier) ? readGroup('claudeGpt', quota.claudeGpt, windows) : []),
  ];
}

/** One model group's buckets, for compact one-line displays. */
export interface GroupRow {
  group: QuotaGroupKey;
  /** "Gemini", "Claude + GPT" */
  label: string;
  weekly?: BucketReading;
  /** Only when the tier has a 5-hour window and the bucket is not disabled. */
  fiveHour?: BucketReading;
  /** The bucket with less left (it runs out first); weekly on a tie. Undefined when nothing is known. */
  lowest?: BucketReading;
}

/**
 * Rows for the model groups available on the account, in display order.
 */
export function groupRows(quota: AccountQuotaSummary | undefined, tierOrPlan?: string): GroupRow[] {
  const readings = readBuckets(quota, tierOrPlan);
  const groups: QuotaGroupKey[] = hasClaudeGptQuota(quotaTierFor(tierOrPlan, quota?.tierName))
    ? ['gemini', 'claudeGpt']
    : ['gemini'];
  return groups.map((group) => {
    const weekly = readings.find((r) => r.group === group && r.window === 'weekly');
    const fiveHour = readings.find((r) => r.group === group && r.window === 'fiveHour');
    const known = [weekly, fiveHour].filter(
      (r): r is BucketReading & { percent: number } => r?.percent !== undefined && !Number.isNaN(r.percent)
    );
    let lowest: BucketReading | undefined = known[0];
    for (const r of known) {
      if (lowest?.percent !== undefined && r.percent < lowest.percent) lowest = r;
    }
    return { group, label: GROUP_LABEL[group], weekly, fiveHour, lowest };
  });
}

export { accountDisplayName } from './accountName';
