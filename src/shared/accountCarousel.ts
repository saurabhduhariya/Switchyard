import type { AccountMeta } from './messages';
import { estimateQuotaSummary, shouldEstimate } from './quotaEstimate';
import { type BucketReading, isLowQuota, quotaLevel, readBuckets } from './quotaRules';

type NumericReading = BucketReading & { percent: number };

/** How one saved account compares as a place to switch to. Higher ranks first. */
export interface RankedAccount {
  account: AccountMeta;
  /**
   * The signed-in account's low buckets that this account covers: the same bucket here is
   * healthy (`quotaLevel` 'ok') and has more left than on the signed-in account.
   */
  rescued: Array<{ low: BucketReading; better: BucketReading }>;
  /** Over the compared buckets: 3 healthy, 2 some left but not healthy, 1 no reading, 0 empty. */
  band: 3 | 2 | 1 | 0;
  /** Lowest compared bucket, -1 when unknown. */
  scopeMin: number;
  /** Lowest of all its buckets, -1 when unknown. */
  allMin: number;
  /** Average of all its buckets, -1 when unknown. */
  allAvg: number;
}

function numericReadings(readings: BucketReading[]): NumericReading[] {
  return readings.filter((b): b is NumericReading => b.percent !== undefined && !Number.isNaN(b.percent));
}

function bandOf(minPercent: number): RankedAccount['band'] {
  const level = quotaLevel(minPercent);
  if (level === 'ok') return 3;
  if (level === 'empty') return 0;
  return 2;
}

/**
 * The signed-in account's buckets that are low. Its own numbers are estimated when they are not
 * a recent live read, so a stale "0%" whose reset already passed does not count as low.
 */
export function activeLowBuckets(
  accounts: AccountMeta[],
  activeId: string | undefined,
  now: number = Date.now()
): BucketReading[] {
  if (!activeId) return [];
  const active = accounts.find((a) => a.id === activeId);
  if (!active?.quota) return [];
  const quota = shouldEstimate(active.quota, true, now) ? estimateQuotaSummary(active.quota, now) : active.quota;
  return readBuckets(quota, active.plan).filter((b) => isLowQuota(b.percent));
}

function rankOne(account: AccountMeta, lowBuckets: BucketReading[], now: number): RankedAccount {
  // Other accounts are never live, so their numbers are estimated (a passed reset counts as refilled).
  const readings = account.quota
    ? numericReadings(readBuckets(estimateQuotaSummary(account.quota, now), account.plan))
    : [];

  const rescued: RankedAccount['rescued'] = [];
  const compared: NumericReading[] = [];
  for (const low of lowBuckets) {
    const match = readings.find((r) => r.group === low.group && r.window === low.window);
    if (!match) continue; // e.g. a Starter account has no 5-hour window to compare
    compared.push(match);
    if (quotaLevel(match.percent) === 'ok' && match.percent > (low.percent ?? 0)) {
      rescued.push({ low, better: match });
    }
  }

  // Compare the buckets that are running out on the signed-in account; with none of those, all buckets.
  const scope = compared.length > 0 ? compared : readings;
  if (scope.length === 0) {
    return { account, rescued, band: 1, scopeMin: -1, allMin: -1, allAvg: -1 };
  }

  const scopeMin = Math.min(...scope.map((r) => r.percent));
  const allMin = Math.min(...readings.map((r) => r.percent));
  const allAvg = readings.reduce((sum, r) => sum + r.percent, 0) / readings.length;
  return { account, rescued, band: bandOf(scopeMin), scopeMin, allMin, allAvg };
}

/**
 * The one ranking of saved accounts (excluding `activeId`). Used by the quota hint, the
 * "Cycle to Next Best Account" command and the status bar "Switch to" links, so they always agree.
 *
 * Order, first difference wins:
 * 1. Covers more of the signed-in account's low buckets.
 * 2. Band of the compared buckets: healthy, then some left, then no reading, then empty.
 * 3. Pinned before unpinned.
 * 4. Lowest compared bucket, highest first.
 * 5. Lowest bucket overall, highest first.
 * 6. Average of all buckets, highest first.
 * 7. Least recently used first, so tied accounts take turns.
 * 8. Email, A to Z.
 *
 * When nothing on the signed-in account is low, steps 1 and 4 change nothing, so this is the
 * plain "pinned and healthy first, then most quota left" order.
 */
export function rankAccounts(
  accounts: AccountMeta[],
  activeId: string | undefined,
  now: number = Date.now()
): RankedAccount[] {
  const lowBuckets = activeLowBuckets(accounts, activeId, now);
  const ranked = accounts.filter((a) => a.id !== activeId).map((a) => rankOne(a, lowBuckets, now));

  ranked.sort((a, b) => {
    if (b.rescued.length !== a.rescued.length) return b.rescued.length - a.rescued.length;
    if (b.band !== a.band) return b.band - a.band;
    const aPinned = a.account.pinned === true;
    const bPinned = b.account.pinned === true;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (b.scopeMin !== a.scopeMin) return b.scopeMin - a.scopeMin;
    if (b.allMin !== a.allMin) return b.allMin - a.allMin;
    if (b.allAvg !== a.allAvg) return b.allAvg - a.allAvg;
    const aUsed = a.account.lastUsedAt ?? 0;
    const bUsed = b.account.lastUsedAt ?? 0;
    if (aUsed !== bUsed) return aUsed - bUsed;
    return a.account.email.localeCompare(b.account.email);
  });

  return ranked;
}

/** Saved accounts (excluding `activeId`) in `rankAccounts` order. */
export function rankCarouselCandidates(
  accounts: AccountMeta[],
  activeId: string | undefined,
  now: number = Date.now()
): AccountMeta[] {
  return rankAccounts(accounts, activeId, now).map((r) => r.account);
}

/** The account "Cycle to Next Best Account" switches to: the first in `rankAccounts` order. */
export function selectNextCarouselAccount(
  accounts: AccountMeta[],
  activeId: string | undefined,
  now: number = Date.now()
): AccountMeta | undefined {
  return rankAccounts(accounts, activeId, now)[0]?.account;
}
