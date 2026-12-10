import { BACKUP_RETENTION } from '../constants';

/**
 * Settings the accounts panel (webview) may change through `updateSetting`, and the values
 * each one accepts. Anything else is refused, so a compromised or buggy webview cannot set
 * `executablePath` (the program launched on the next switch), `captureWindowArgs`, or any other
 * `switchyard.*` setting the panel has no control for. Pure: no `vscode` import, so it is tested
 * directly.
 */

export const WEBVIEW_SETTABLE = {
  mode: ['tokenSwap', 'profile'],
  addAccountMethod: ['sideWindow', 'signOutRestart'],
  statusBarMode: ['minimal', 'quota', 'compactGraph', 'burnRate'],
  maskEmails: 'boolean',
  confirmBeforeSwitch: 'boolean',
  /** Same range as the stepper in SettingsView.svelte (BACKUP_RETENTION in src/constants.ts). */
  backupRetention: { min: BACKUP_RETENTION.min, max: BACKUP_RETENTION.max },
} as const satisfies Record<string, readonly string[] | 'boolean' | { min: number; max: number }>;

export type WebviewSettingKey = keyof typeof WEBVIEW_SETTABLE;

export type WebviewSettingCheck =
  | { ok: true; key: WebviewSettingKey; value: string | boolean | number }
  | { ok: false; reason: string };

function isSettableKey(key: unknown): key is WebviewSettingKey {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(WEBVIEW_SETTABLE, key);
}

/** Checks one `updateSetting` message from the webview. */
export function checkWebviewSetting(key: unknown, value: unknown): WebviewSettingCheck {
  if (!isSettableKey(key)) {
    return { ok: false, reason: 'not a setting the panel can change' };
  }
  const rule = WEBVIEW_SETTABLE[key];
  if (rule === 'boolean') {
    return typeof value === 'boolean' ? { ok: true, key, value } : { ok: false, reason: 'expected true or false' };
  }
  if (Array.isArray(rule)) {
    return typeof value === 'string' && (rule as readonly string[]).includes(value)
      ? { ok: true, key, value }
      : { ok: false, reason: `expected one of ${rule.join(', ')}` };
  }
  const { min, max } = rule as { min: number; max: number };
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? { ok: true, key, value }
    : { ok: false, reason: `expected a whole number from ${min} to ${max}` };
}

/** A short, printable form of an untrusted key for the log. */
export function describeKeyForLog(key: unknown): string {
  const text = typeof key === 'string' ? key : typeof key;
  return text.replace(/[^\w.-]/g, '?').slice(0, 60);
}
