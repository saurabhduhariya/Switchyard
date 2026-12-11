import { describe, expect, it } from 'vitest';
import type { AccountQuotaSummary } from '../../src/shared/messages';
import {
  DEFAULT_WINDOWS,
  groupRows,
  hasFiveHourWindow,
  isLowQuota,
  isProTier,
  isStarterTier,
  isUltraTier,
  LOW_QUOTA_PERCENT,
  quotaLevel,
  readBuckets,
  TIERS,
  tierSpec,
  type TierSpec,
  WARN_QUOTA_PERCENT,
  windowsForTier,
} from '../../src/shared/quotaRules';

describe('groupRows (compact rows show weekly and 5h)', () => {
  const pro = (g: [number, number], c: [number, number]): AccountQuotaSummary => ({
    tierName: 'Google AI Pro Quota',
    updatedAt: 1,
    source: 'live',
    gemini: {
      name: 'Gemini',
      weekly: { remainingPercent: g[0], resetTime: '2026-10-20T00:00:00Z' },
      fiveHour: { remainingPercent: g[1], resetTime: '2026-10-10T17:00:00Z' },
    },
    claudeGpt: {
      name: 'Claude + GPT',
      weekly: { remainingPercent: c[0], resetTime: '2026-10-20T00:00:00Z' },
      fiveHour: { remainingPercent: c[1], resetTime: '2026-10-10T17:00:00Z' },
    },
  });

  it('gives both groups with weekly and 5h on Pro, and the bar follows the one with less left', () => {
    const rows = groupRows(pro([80, 42], [30, 90]), 'Google AI Pro');
    expect(rows.map((r) => r.label)).toEqual(['Gemini', 'Claude + GPT']);
    expect([rows[0]!.weekly?.percent, rows[0]!.fiveHour?.percent, rows[0]!.lowest?.window]).toEqual([80, 42, 'fiveHour']);
    expect([rows[1]!.weekly?.percent, rows[1]!.fiveHour?.percent, rows[1]!.lowest?.window]).toEqual([30, 90, 'weekly']);
  });

  it('picks weekly on a tie', () => {
    expect(groupRows(pro([50, 50], [50, 50]), 'Google AI Pro')[0]!.lowest?.window).toBe('weekly');
  });

  it('has no 5h on Starter, even when the hub sends a 3p-5h bucket', () => {
    const q = pro([70, 20], [60, 10]);
    q.tierName = 'Antigravity Starter Quota';
    const rows = groupRows(q, 'Antigravity Starter');
    expect(rows.map((r) => r.fiveHour)).toEqual([undefined]);
    expect(rows.map((r) => r.lowest?.percent)).toEqual([70]);
  });

  it('drops a disabled 5h bucket', () => {
    const q = pro([70, 20], [60, 10]);
    q.claudeGpt.fiveHour = { remainingPercent: 100, disabled: true };
    const rows = groupRows(q, 'Google AI Pro');
    expect(rows[1]!.fiveHour).toBeUndefined();
    expect(rows[1]!.lowest?.percent).toBe(60);
  });

  it('keeps the estimated flag per bucket', () => {
    const q = pro([70, 20], [60, 10]);
    q.gemini.fiveHour = { remainingPercent: 100, estimated: true };
    const row = groupRows(q, 'Google AI Pro')[0]!;
    expect(row.weekly?.estimated).toBe(false);
    expect(row.fiveHour?.estimated).toBe(true);
  });

  it('returns empty rows when there is no quota or no number', () => {
    expect(groupRows(undefined).map((r) => [r.weekly, r.fiveHour, r.lowest])).toEqual([
      [undefined, undefined, undefined],
      [undefined, undefined, undefined],
    ]);
    const q = pro([70, 20], [60, 10]);
    q.claudeGpt = { name: 'Claude + GPT' };
    expect(groupRows(q, 'Google AI Pro')[1]!.lowest).toBeUndefined();
  });
});

describe('quotaLevel: the one definition of low', () => {
  it('uses 10% for low and 25% for amber', () => {
    expect(LOW_QUOTA_PERCENT).toBe(10);
    expect(WARN_QUOTA_PERCENT).toBe(25);
  });

  it.each([
    [undefined, 'unknown'],
    [null, 'unknown'],
    [NaN, 'unknown'],
    [-3, 'empty'],
    [0, 'empty'],
    [0.01, 'low'],
    [10, 'low'],
    [10.01, 'warn'],
    [11, 'warn'],
    [25, 'warn'],
    [25.01, 'ok'],
    [26, 'ok'],
    [100, 'ok'],
  ] as const)('%s%% is %s', (pct, level) => {
    expect(quotaLevel(pct as number | undefined)).toBe(level);
  });

  it('isLowQuota is true for low and empty only', () => {
    expect([0, 5, 10].map(isLowQuota)).toEqual([true, true, true]);
    expect([10.5, 25, 80, undefined, NaN].map(isLowQuota)).toEqual([false, false, false, false, false]);
  });
});

const quotaWith = (tierName: string): AccountQuotaSummary => ({
  tierName,
  updatedAt: 1,
  source: 'live',
  gemini: {
    name: 'Gemini',
    weekly: { remainingPercent: 50, resetTime: '2026-10-20T00:00:00Z' },
    fiveHour: { remainingPercent: 70, resetTime: '2026-10-10T17:00:00Z' },
  },
  claudeGpt: {
    name: 'Claude + GPT',
    weekly: { remainingPercent: 60, resetTime: '2026-10-20T00:00:00Z' },
    fiveHour: { remainingPercent: 80, resetTime: '2026-10-10T17:00:00Z' },
  },
});

describe('tier table', () => {
  it('every entry is well formed and its regex has no sticky state', () => {
    expect(TIERS.length).toBeGreaterThan(0);
    for (const spec of TIERS) {
      expect(spec.id).toBeTruthy();
      expect(spec.label).toBeTruthy();
      expect(spec.match.global).toBe(false);
      expect(spec.match.sticky).toBe(false);
      // repeated calls must give the same answer (a /g regex would alternate)
      const first = spec.match.test(spec.label);
      expect(spec.match.test(spec.label)).toBe(first);
      expect(spec.match.test(spec.label)).toBe(first);
    }
  });

  it('every entry matches its own label and resolves to itself', () => {
    for (const spec of TIERS) {
      expect(tierSpec(spec.label)?.id).toBe(spec.id);
    }
  });

  it.each([
    ['Antigravity Starter Quota', { weekly: true, fiveHour: false }],
    ['starter-tier', { weekly: true, fiveHour: false }],
    ['free-tier', { weekly: true, fiveHour: false }],
    ['Google AI Pro Quota', { weekly: true, fiveHour: true }],
    ['g1-pro-tier', { weekly: true, fiveHour: true }],
    ['Google AI Ultra Quota', { weekly: true, fiveHour: true }],
    ['g1-ultra-tier', { weekly: true, fiveHour: true }],
  ])('%s -> windows %j', (name, windows) => {
    // Note: if windows has extra property from object comparison, windowsForTier returns QuotaWindows
    const expected = 'freeHour' in windows ? { weekly: windows.weekly, fiveHour: windows.fiveHour } : windows;
    expect(windowsForTier(name)).toEqual(expected);
  });

  it('tiers that are not in the table, or no tier at all, get both windows', () => {
    expect(windowsForTier('Antigravity Quota')).toEqual(DEFAULT_WINDOWS);
    expect(windowsForTier('Some Future Plan')).toEqual(DEFAULT_WINDOWS);
    expect(windowsForTier(undefined)).toEqual(DEFAULT_WINDOWS);
    expect(windowsForTier('')).toEqual(DEFAULT_WINDOWS);
    expect(tierSpec('Some Future Plan')).toBeUndefined();
  });

  it('the predicates agree with the table', () => {
    expect(isStarterTier('Antigravity Starter Quota')).toBe(true);
    expect(isUltraTier('Google AI Ultra')).toBe(true);
    expect(isProTier('Google AI Pro')).toBe(true);
    expect(isProTier('Google AI Ultra')).toBe(false); // Ultra is never Pro
    expect(hasFiveHourWindow('Antigravity Starter Quota')).toBe(false);
    expect(hasFiveHourWindow('Google AI Pro')).toBe(true);
    expect(hasFiveHourWindow(undefined)).toBe(true);
  });

  it('recognises standard free trials separately from Free and paid Pro', () => {
    expect(tierSpec('Google AI Pro (free trial)')?.id).toBe('proTrial');
    expect(tierSpec('g1-pro-trial-tier')?.id).toBe('proTrial');
    expect(tierSpec('Google AI Pro (eligible premium device trial)')?.id).toBe('pro');
  });

  it('readBuckets follows the table: Starter lists only weekly buckets, Pro lists both', () => {
    expect(readBuckets(quotaWith('Antigravity Starter Quota')).map((b) => b.label)).toEqual([
      'Gemini weekly',
    ]);
    expect(readBuckets(quotaWith('Google AI Pro Quota')).map((b) => b.label)).toEqual([
      'Gemini weekly',
      'Gemini 5h',
      'Claude + GPT weekly',
      'Claude + GPT 5h',
    ]);
  });

  it.each(['Google AI Plus', 'Free & Plus', 'Google AI Pro (Trial)'])(
    'hides cached third-party quota for %s',
    (plan) => {
      const quota = quotaWith('Antigravity Quota');
      expect(groupRows(quota, plan).map((row) => row.group)).toEqual(['gemini']);
      expect(readBuckets(quota, plan).every((bucket) => bucket.group === 'gemini')).toBe(true);
    }
  );

  it('uses the reported trial tier for legacy Pro accounts and keeps the paid model groups for paid tiers', () => {
    const quota = quotaWith('Google AI Pro (Trial) Quota');
    expect(groupRows(quota, 'Google AI Pro').map((row) => row.group)).toEqual(['gemini']);
    expect(groupRows(quotaWith('Google AI Pro (Paid)'), 'Google AI Pro').map((row) => row.group))
      .toEqual(['gemini', 'claudeGpt']);
    expect(groupRows(quotaWith('Enterprise'), 'Enterprise').map((row) => row.group))
      .toEqual(['gemini', 'claudeGpt']);
  });

  it('a new tier is supported by adding one table entry (no other code changes)', () => {
    const fake: TierSpec = {
      id: 'pro',
      label: 'Experimental',
      match: /\bexperimental\b/i,
      windows: { weekly: false, fiveHour: true }, // a tier that has only a 5-hour window
    };
    (TIERS as TierSpec[]).unshift(fake);
    try {
      expect(windowsForTier('Experimental Plan')).toEqual({ weekly: false, fiveHour: true });
      expect(readBuckets(quotaWith('Experimental Plan')).map((b) => b.label)).toEqual([
        'Gemini 5h',
        'Claude + GPT 5h',
      ]);
    } finally {
      (TIERS as TierSpec[]).shift();
    }
    expect(windowsForTier('Experimental Plan')).toEqual(DEFAULT_WINDOWS);
  });

  it('readBuckets prefers the account plan over a degraded quota tier name', () => {
    // a Pro account whose quota arrived labelled Starter must still read as Pro
    const buckets = readBuckets(quotaWith('Antigravity Starter Quota'), 'Google AI Pro');
    expect(buckets.map((b) => b.window)).toContain('fiveHour');
  });
});
