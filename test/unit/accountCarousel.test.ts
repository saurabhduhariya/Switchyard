import { describe, expect, it } from 'vitest';
import { rankAccounts, rankCarouselCandidates, selectNextCarouselAccount } from '../../src/shared/accountCarousel';
import type { AccountMeta, AccountQuotaSummary } from '../../src/shared/messages';
import { suggestBestAccount } from '../../src/shared/quotaSuggest';
import { buildStatusBarPresentation } from '../../src/shared/statusBarModel';

const NOW = Date.parse('2026-10-10T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function quota(g: [number, number], c: [number, number], resetOffsetMs = 3 * DAY): AccountQuotaSummary {
  return {
    tierName: 'Google AI Pro Quota',
    updatedAt: NOW - 60_000,
    source: 'cache',
    gemini: {
      name: 'Gemini',
      weekly: { remainingPercent: g[0], resetTime: iso(resetOffsetMs) },
      fiveHour: { remainingPercent: g[1], resetTime: iso(2 * HOUR) },
    },
    claudeGpt: {
      name: 'Claude + GPT',
      weekly: { remainingPercent: c[0], resetTime: iso(4 * DAY) },
      fiveHour: { remainingPercent: c[1], resetTime: iso(2 * HOUR) },
    },
  };
}

function acct(id: string, extra: Partial<AccountMeta> = {}): AccountMeta {
  return { id, email: `${id}@example.com`, addedAt: 1, ...extra };
}

describe('accountCarousel', () => {
  it('returns undefined when there are no other candidates', () => {
    expect(selectNextCarouselAccount([], undefined, NOW)).toBeUndefined();
    expect(selectNextCarouselAccount([acct('a')], 'a', NOW)).toBeUndefined();
  });

  it('prioritizes pinned healthy accounts over unpinned higher-quota accounts', () => {
    const accounts = [
      acct('active', { quota: quota([10, 10], [10, 10]) }),
      acct('unpinned-full', { quota: quota([100, 100], [100, 100]) }),
      acct('pinned-healthy', { pinned: true, quota: quota([70, 80], [60, 75]) }),
    ];
    expect(selectNextCarouselAccount(accounts, 'active', NOW)?.id).toBe('pinned-healthy');
  });

  it('skips pinned account if exhausted and prefers healthy alternative', () => {
    const accounts = [
      acct('active', { quota: quota([10, 10], [10, 10]) }),
      acct('pinned-empty', { pinned: true, quota: quota([0, 0], [50, 50]) }),
      acct('healthy', { quota: quota([85, 80], [90, 80]) }),
    ];
    expect(selectNextCarouselAccount(accounts, 'active', NOW)?.id).toBe('healthy');
  });

  it('prefers higher quota within the same health tier', () => {
    const accounts = [
      acct('active', { quota: quota([5, 5], [5, 5]) }),
      acct('medium', { quota: quota([40, 50], [45, 50]) }),
      acct('best', { quota: quota([90, 95], [85, 95]) }),
    ];
    expect(selectNextCarouselAccount(accounts, 'active', NOW)?.id).toBe('best');
  });

  it('uses estimated reset values when inactive accounts have passed their reset time', () => {
    const staleResetPassed: AccountQuotaSummary = {
      tierName: 'Antigravity Starter Quota',
      updatedAt: NOW - 3 * DAY,
      source: 'cache',
      gemini: { name: 'Gemini', weekly: { remainingPercent: 0, resetTime: iso(-2 * HOUR) } },
      claudeGpt: { name: 'Claude + GPT', weekly: { remainingPercent: 0, resetTime: iso(-2 * HOUR) } },
    };
    const accounts = [
      acct('active', { quota: quota([5, 5], [5, 5]) }),
      acct('refilled', { plan: 'Free', quota: staleResetPassed }),
      acct('low', { quota: quota([20, 20], [20, 20]) }),
    ];
    expect(selectNextCarouselAccount(accounts, 'active', NOW)?.id).toBe('refilled');
  });

  it('counts a pinned account as healthy only above the amber line (25%)', () => {
    const at25 = [
      acct('active', { quota: quota([5, 5], [5, 5]) }),
      acct('pinned-amber', { pinned: true, quota: quota([25, 90], [90, 90]) }),
      acct('healthy', { quota: quota([30, 30], [30, 30]) }),
    ];
    expect(selectNextCarouselAccount(at25, 'active', NOW)?.id).toBe('healthy');

    const at26 = [
      acct('active', { quota: quota([5, 5], [5, 5]) }),
      acct('pinned-ok', { pinned: true, quota: quota([26, 90], [90, 90]) }),
      acct('healthy', { quota: quota([30, 30], [30, 30]) }),
    ];
    expect(selectNextCarouselAccount(at26, 'active', NOW)?.id).toBe('pinned-ok');
  });

  it('the quota hint, Ctrl+Alt+S and the first tooltip link pick the same pinned account on a tie', () => {
    const accounts = [
      acct('active', { quota: quota([5, 60], [80, 80]) }), // Gemini weekly low
      acct('b-unpinned', { quota: quota([80, 80], [80, 80]) }),
      acct('c-pinned', { pinned: true, quota: quota([80, 80], [80, 80]) }),
    ];
    expect(suggestBestAccount(accounts, 'active', NOW)?.accountId).toBe('c-pinned');
    expect(selectNextCarouselAccount(accounts, 'active', NOW)?.id).toBe('c-pinned');
    const tooltip = buildStatusBarPresentation(accounts, 'active', false, { now: NOW }).tooltipMarkdown;
    const firstLink = tooltip.match(/switchyard\.switchAccount\?([^)]+)\)/)?.[1];
    expect(JSON.parse(decodeURIComponent(firstLink!))).toEqual(['c-pinned']);
  });

  it('when the active account is low, covering more low buckets beats being pinned', () => {
    const starterQuota: AccountQuotaSummary = {
      tierName: 'Antigravity Starter Quota',
      updatedAt: NOW - 60_000,
      source: 'cache',
      gemini: { name: 'Gemini', weekly: { remainingPercent: 95, resetTime: iso(3 * DAY) } },
      claudeGpt: { name: 'Claude + GPT', weekly: { remainingPercent: 95, resetTime: iso(4 * DAY) } },
    };
    const accounts = [
      acct('active', { quota: quota([5, 5], [80, 80]) }), // Gemini weekly and 5h both low
      // Pinned and healthy, but Starter has no 5h window: it covers only Gemini weekly.
      acct('pinned-starter', { pinned: true, plan: 'Antigravity Starter', quota: starterQuota }),
      acct('pro', { quota: quota([60, 60], [80, 80]) }), // covers both
    ];
    const ranked = rankAccounts(accounts, 'active', NOW);
    expect(ranked.map((r) => [r.account.id, r.rescued.length])).toEqual([
      ['pro', 2],
      ['pinned-starter', 1],
    ]);
    expect(suggestBestAccount(accounts, 'active', NOW)?.accountId).toBe('pro');
    expect(selectNextCarouselAccount(accounts, 'active', NOW)?.id).toBe('pro');
  });

  it('ranks exactly like before when nothing on the active account is low', () => {
    const accounts = [
      acct('active', { quota: quota([70, 70], [70, 70]) }),
      acct('empty', { quota: quota([0, 50], [50, 50]) }),
      acct('pinned-amber', { pinned: true, quota: quota([20, 90], [90, 90]) }),
      acct('amber', { quota: quota([22, 90], [90, 90]) }),
      acct('unknown'),
      acct('healthy', { quota: quota([60, 60], [60, 60]) }),
      acct('pinned-healthy', { pinned: true, quota: quota([40, 40], [40, 40]) }),
    ];
    expect(rankCarouselCandidates(accounts, 'active', NOW).map((a) => a.id)).toEqual([
      'pinned-healthy',
      'healthy',
      'pinned-amber',
      'amber',
      'unknown',
      'empty',
    ]);
    expect(suggestBestAccount(accounts, 'active', NOW)).toBeUndefined();
  });

  it('the quota hint always names the first ranked account (randomized account sets)', () => {
    // Small deterministic PRNG so a failure is reproducible.
    let seed = 20261130;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const pct = () => {
      const r = rand();
      if (r < 0.15) return 0;
      if (r < 0.35) return Math.round(rand() * 10);
      if (r < 0.5) return 10 + Math.round(rand() * 20);
      return Math.round(rand() * 100);
    };
    let suggested = 0;
    for (let round = 0; round < 300; round++) {
      const count = 2 + Math.floor(rand() * 4);
      const accounts: AccountMeta[] = [];
      for (let i = 0; i < count; i++) {
        const starter = rand() < 0.25;
        const q = quota([pct(), pct()], [pct(), pct()], rand() < 0.2 ? -HOUR : 3 * DAY);
        if (starter) {
          q.tierName = 'Antigravity Starter Quota';
          q.gemini!.fiveHour = undefined;
          q.claudeGpt!.fiveHour = undefined;
        }
        accounts.push(
          acct(`a${i}`, {
            pinned: rand() < 0.3,
            plan: starter ? 'Antigravity Starter' : 'Google AI Pro',
            lastUsedAt: Math.floor(rand() * 5) * HOUR,
            quota: rand() < 0.1 ? undefined : q,
          })
        );
      }
      const suggestion = suggestBestAccount(accounts, 'a0', NOW);
      const next = selectNextCarouselAccount(accounts, 'a0', NOW);
      if (suggestion) {
        suggested++;
        expect(suggestion.accountId, `round ${round}`).toBe(next?.id);
      }
    }
    expect(suggested).toBeGreaterThan(20); // the loop really exercised the hint
  });

  it('uses LRU lastUsedAt to cycle evenly when accounts tie on health and quota', () => {
    const a = acct('a', { lastUsedAt: NOW - 1 * HOUR, quota: quota([100, 100], [100, 100]) });
    const b = acct('b', { lastUsedAt: NOW - 5 * HOUR, quota: quota([100, 100], [100, 100]) });
    const c = acct('c', { lastUsedAt: NOW - 3 * HOUR, quota: quota([100, 100], [100, 100]) });

    // On 'a', 'b' was used longest ago -> switches to 'b'
    expect(selectNextCarouselAccount([a, b, c], 'a', NOW)?.id).toBe('b');

    // Now simulate 'b' just became most recently used, leaving 'c' older than 'a' -> switches to 'c'
    const bRecent = { ...b, lastUsedAt: NOW };
    expect(selectNextCarouselAccount([a, bRecent, c], 'b', NOW)?.id).toBe('c');

    const ranked = rankCarouselCandidates([a, bRecent, c], 'b', NOW);
    expect(ranked.map((x) => x.id)).toEqual(['c', 'a']);
  });
});

