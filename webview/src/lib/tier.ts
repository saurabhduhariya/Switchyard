/**
 * Helpers about an account's Antigravity tier and how to present its quota.
 */

import { shortTierName } from '../../../src/shared/formatQuota';
import { quotaLevel } from '../../../src/shared/quotaRules';

export {
  hasFiveHourWindow,
  isPlanTierCompatible,
  isProTier,
  isStarterTier,
  isUltraTier,
  TIERS,
  tierSpec,
  windowsForTier,
} from '../../../src/shared/quotaRules';

export { shortTierName };

export type QuotaTone = 'good' | 'warn' | 'low' | 'unknown';

/** Colour band for the remaining percentage. Never the only signal: the number is always shown. */
export function quotaTone(remainingPercent?: number): QuotaTone {
  switch (quotaLevel(remainingPercent)) {
    case 'unknown':
      return 'unknown';
    case 'empty':
    case 'low':
      return 'low';
    case 'warn':
      return 'warn';
    default:
      return 'good';
  }
}

/** Clamp to 0-100 for drawing a bar. */
export function barWidth(remainingPercent?: number): number {
  if (remainingPercent === undefined || remainingPercent === null || isNaN(remainingPercent)) {
    return 0;
  }
  return Math.max(0, Math.min(100, remainingPercent));
}

// Moved to src/shared/formatQuota.ts so the status bar and the cards share them.
export { isStale, STALE_AFTER_MS } from '../../../src/shared/formatQuota';
