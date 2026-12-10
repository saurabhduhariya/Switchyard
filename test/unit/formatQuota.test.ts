import { describe, it, expect } from 'vitest';
import {
  formatCountdown,
  formatCompactAge,
  formatDelayShort,
  formatPercentage,
  formatPercentShort,
  formatResetShort,
  formatTteShort,
  formatPacingBucketLabel,
  compactTierBadge,
  describeQuotaFreshness,
} from '../../src/shared/formatQuota';

describe('formatQuota', () => {
  describe('formatCountdown', () => {
    it('returns "Resets in -" when resetTime is missing or invalid', () => {
      expect(formatCountdown(undefined)).toBe('Resets in -');
      expect(formatCountdown('')).toBe('Resets in -');
      expect(formatCountdown('invalid-date')).toBe('Resets in -');
    });

    it('returns "Quota Reset" when the reset timestamp has already passed', () => {
      const past = new Date(Date.now() - 60_000).toISOString();
      expect(formatCountdown(past)).toBe('Quota Reset');
    });

    it('formats days and hours correctly', () => {
      const future = new Date(Date.now() + (2 * 86400 + 3 * 3600 + 30) * 1000).toISOString();
      expect(formatCountdown(future)).toBe('Resets in 2d 3h');
    });

    it('formats hours and minutes correctly', () => {
      const future = new Date(Date.now() + (4 * 3600 + 15 * 60 + 30) * 1000).toISOString();
      expect(formatCountdown(future)).toBe('Resets in 4h 15m');
    });

    it('formats minutes only when under 1 hour', () => {
      const future = new Date(Date.now() + (25 * 60 + 10) * 1000).toISOString();
      expect(formatCountdown(future)).toBe('Resets in 25m');
    });
  });

  describe('formatResetShort & compactTierBadge & formatPercentShort', () => {
    it('formats compact countdown strings without prefix', () => {
      const now = Date.parse('2026-10-10T12:00:00Z');
      expect(formatResetShort(undefined, now)).toBe('—');
      expect(formatResetShort(new Date(now - 10_000).toISOString(), now)).toBe('Reset');
      expect(formatResetShort(new Date(now + 30_000).toISOString(), now)).toBe('< 1m');
      expect(formatResetShort(new Date(now + 2 * 86_400_000 + 3 * 3_600_000).toISOString(), now)).toBe('2d 3h');
      expect(formatResetShort(new Date(now + 4 * 3_600_000 + 15 * 60_000).toISOString(), now)).toBe('4h 15m');
    });

    it('formats short percentages guarding >0 and <100 boundaries', () => {
      expect(formatPercentShort(undefined)).toBe('-');
      expect(formatPercentShort(0)).toBe('0%');
      expect(formatPercentShort(0.4)).toBe('<1%');
      expect(formatPercentShort(99.6)).toBe('99%');
      expect(formatPercentShort(100)).toBe('100%');
      expect(formatPercentShort(67.6)).toBe('68%');
    });

    it('creates concise tier badges for minimal status bar', () => {
      expect(compactTierBadge('Google AI Pro Quota')).toBe('Pro');
      expect(compactTierBadge('Google AI Ultra Quota')).toBe('Ultra');
      expect(compactTierBadge('Antigravity Starter Quota')).toBe('Starter');
      expect(compactTierBadge('Antigravity Quota')).toBeUndefined();
      expect(compactTierBadge(undefined)).toBeUndefined();
    });

    it('formats time-to-exhaustion and pacing bucket labels concisely', () => {
      expect(formatTteShort(null)).toBeUndefined();
      expect(formatTteShort(-5)).toBeUndefined();
      expect(formatTteShort(35)).toBe('~35m left');
      expect(formatTteShort(126)).toBe('~2.1h left');
      expect(formatTteShort(120, false)).toBe('~2h');
      expect(formatPacingBucketLabel('gemini.fiveHour')).toBe('Gemini 5h');
      expect(formatPacingBucketLabel('claudeGpt.weekly')).toBe('Claude + GPT weekly');
      expect(formatDelayShort(undefined)).toBeUndefined();
      expect(formatDelayShort(35)).toBe('~35s');
      expect(formatDelayShort(75)).toBe('~1m');
      expect(formatDelayShort(300)).toBe('~5m');
    });
  });

  describe('describeQuotaFreshness (same wording on cards and in the status bar)', () => {
    const NOW = Date.parse('2026-11-30T12:00:00Z');
    const MIN = 60_000;

    it('says "No reading yet" without a quota, never "Live"', () => {
      expect(describeQuotaFreshness(undefined, { isActive: true, now: NOW })).toMatchObject({
        text: 'No reading yet',
        stale: false,
        warn: false,
      });
      expect(describeQuotaFreshness(undefined, { isActive: false, now: NOW }).text).toBe('No reading yet');
      expect(describeQuotaFreshness(undefined, { isActive: true, readFailing: true, now: NOW }).warn).toBe(true);
    });

    it('says "Live" only for a fresh live read of the signed-in account', () => {
      expect(describeQuotaFreshness({ updatedAt: NOW - 30_000, source: 'live' }, { isActive: true, now: NOW })).toMatchObject({
        text: 'Live',
        warn: false,
      });
      expect(describeQuotaFreshness({ updatedAt: NOW - 2 * MIN, source: 'live' }, { isActive: true, now: NOW }).text).toBe(
        'Updated 2m ago'
      );
    });

    it('marks database-fallback readings and failing reads on the signed-in account', () => {
      expect(describeQuotaFreshness({ updatedAt: NOW - 30_000, source: 'vscdb' }, { isActive: true, now: NOW })).toMatchObject({
        text: 'Updated just now (from IDE database)',
        warn: true,
      });
      const failing = describeQuotaFreshness(
        { updatedAt: NOW - 7 * MIN, source: 'live' },
        { isActive: true, readFailing: true, now: NOW }
      );
      expect(failing.text).toBe('Updated 7m ago (refresh failing)');
      expect(failing.detail).toContain('failing');
      expect(
        describeQuotaFreshness({ updatedAt: NOW - 7 * MIN, source: 'vscdb' }, { isActive: true, readFailing: true, now: NOW })
          .text
      ).toBe('Updated 7m ago (from IDE database, refresh failing)');
      // A fresh live read while the latest refresh fails is not "Live" either.
      expect(
        describeQuotaFreshness({ updatedAt: NOW - 10_000, source: 'live' }, { isActive: true, readFailing: true, now: NOW })
          .text
      ).toBe('Updated just now (refresh failing)');
    });

    it('says "Checked …" for other accounts and flags them as stale after 24 hours', () => {
      const fresh = describeQuotaFreshness({ updatedAt: NOW - 3 * 60 * MIN, source: 'live' }, { isActive: false, now: NOW });
      expect(fresh).toMatchObject({ text: 'Checked 3h ago', stale: false, warn: false });
      expect(fresh.detail).toBe('Quota checked 3h ago.');

      const old = describeQuotaFreshness({ updatedAt: NOW - 25 * 60 * MIN, source: 'live' }, { isActive: false, now: NOW });
      expect(old).toMatchObject({ text: 'Checked 1d 1h ago', stale: true, warn: true });
      expect(old.detail).toContain('may be out of date');
    });

    it('marks a signed-in reading older than a day as stale', () => {
      const r = describeQuotaFreshness({ updatedAt: NOW - 26 * 60 * MIN, source: 'live' }, { isActive: true, now: NOW });
      expect(r).toMatchObject({ text: 'Updated 1d 2h ago', stale: true, warn: true });
    });
  });

  describe('formatCompactAge', () => {
    it('returns "Live" when isLive is true', () => {
      expect(formatCompactAge(Date.now() - 10_000, true)).toBe('Live');
    });

    it('returns "Unknown" when timestamp is undefined', () => {
      expect(formatCompactAge(undefined)).toBe('Unknown');
    });

    it('returns "Just now" for timestamps under 60 seconds', () => {
      expect(formatCompactAge(Date.now() - 30_000)).toBe('Just now');
    });

    it('formats minutes, hours, and days ago', () => {
      expect(formatCompactAge(Date.now() - 15 * 60 * 1000)).toBe('15m ago');
      expect(formatCompactAge(Date.now() - (2 * 3600 + 10 * 60) * 1000)).toBe('2h 10m ago');
      expect(formatCompactAge(Date.now() - (2 * 86400 + 5 * 3600) * 1000)).toBe('2d 5h ago');
    });
  });

  describe('formatPercentage', () => {
    it('returns "-" for undefined or null', () => {
      expect(formatPercentage(undefined)).toBe('-');
    });

    it('formats integer percentages without decimals', () => {
      expect(formatPercentage(0)).toBe('0%');
      expect(formatPercentage(100)).toBe('100%');
    });

    it('formats float percentages with up to 2 decimal places', () => {
      expect(formatPercentage(76.42)).toBe('76.42%');
      expect(formatPercentage(60.3678)).toBe('60.37%');
    });
  });
});
