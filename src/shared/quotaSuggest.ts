import { rankAccounts } from './accountCarousel';
import type { AccountMeta, SwitchSuggestion } from './messages';

function formatPercent(percent: number, estimated: boolean): string {
  const rounded = Math.round(percent * 100) / 100;
  return `${estimated ? '~' : ''}${rounded}%`;
}

function joinTexts(parts: string[]): string {
  if (parts.length <= 2) return parts.join(', ');
  return `${parts.slice(0, 2).join(', ')} +${parts.length - 2} more`;
}

/**
 * Suggests a better account when the signed-in one is running low.
 *
 * - "Low" means `isLowQuota` (at or below LOW_QUOTA_PERCENT).
 * - The suggestion is always the first account in `rankAccounts` order, which is also the account
 *   "Cycle to Next Best Account" picks and the first "Switch to" link in the status bar tooltip.
 * - It is only shown when that account covers at least one low bucket: the same bucket there is
 *   healthy (above WARN_QUOTA_PERCENT) and has more left. Starter accounts have no 5-hour window,
 *   so a low 5-hour bucket is never compared against them.
 * - The signed-in account's own numbers are estimated when they are not a recent live read, so a
 *   stale "0%" whose reset already passed does not trigger a suggestion.
 * - Other accounts are never live, so their numbers are estimated and flagged as such.
 *
 * Pure: no I/O, no clock other than `now`.
 */
export function suggestBestAccount(
  accounts: AccountMeta[],
  activeId: string | undefined,
  now: number = Date.now()
): SwitchSuggestion | undefined {
  if (!activeId) return undefined;
  const best = rankAccounts(accounts, activeId, now)[0];
  if (!best || best.rescued.length === 0) return undefined;

  const lowMatched = best.rescued.map((r) => r.low);
  const verified = best.rescued.map((r) => r.better);
  const signature = lowMatched.map((b) => `${b.group}.${b.window}@${b.resetTime ?? ''}`).join(',');
  return {
    key: `${activeId}|${signature}|${best.account.id}`,
    accountId: best.account.id,
    lowText: joinTexts(lowMatched.map((b) => `${b.label} ${formatPercent(b.percent as number, false)}`)),
    betterText: joinTexts(verified.map((b) => `${b.label} ${formatPercent(b.percent as number, b.estimated === true)}`)),
    estimated: verified.some((b) => b.estimated === true),
  };
}
