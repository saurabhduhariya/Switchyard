import { describe, expect, it } from 'vitest';
import { checkWebviewSetting, describeKeyForLog, WEBVIEW_SETTABLE } from '../../src/ui/webviewSettings';

describe('checkWebviewSetting', () => {
  it.each([
    ['mode', 'tokenSwap'],
    ['mode', 'profile'],
    ['addAccountMethod', 'sideWindow'],
    ['addAccountMethod', 'signOutRestart'],
    ['statusBarMode', 'minimal'],
    ['statusBarMode', 'quota'],
    ['statusBarMode', 'compactGraph'],
    ['statusBarMode', 'burnRate'],
    ['maskEmails', true],
    ['maskEmails', false],
    ['confirmBeforeSwitch', false],
    ['backupRetention', 1],
    ['backupRetention', 20],
  ])('accepts %s = %j', (key, value) => {
    expect(checkWebviewSetting(key, value)).toEqual({ ok: true, key, value });
  });

  it.each([
    // Settings the panel has no control for. executablePath is the program run on the next switch.
    ['executablePath', '/tmp/evil'],
    ['captureWindowArgs', ['--inspect']],
    ['captureWindowDisabledExtensions', []],
    ['notifyOnQuotaReset', false],
    ['suggestBestAccount', true],
    ['switchyard.mode', 'profile'],
    // Object prototype names must not count as allowed keys.
    ['__proto__', 'x'],
    ['constructor', 'x'],
    ['toString', 'x'],
    ['hasOwnProperty', 'x'],
    ['', 'x'],
    [undefined, 'x'],
    [42, 'x'],
  ])('refuses the key %j', (key, value) => {
    const r = checkWebviewSetting(key, value);
    expect(r.ok).toBe(false);
  });

  it.each([
    ['mode', 'evil'],
    ['mode', 1],
    ['statusBarMode', 'QUOTA'],
    ['maskEmails', 'true'],
    ['maskEmails', 1],
    ['confirmBeforeSwitch', null],
    ['backupRetention', 0],
    ['backupRetention', 21],
    ['backupRetention', 2.5],
    ['backupRetention', '5'],
    ['backupRetention', Number.NaN],
    ['backupRetention', Number.POSITIVE_INFINITY],
  ])('refuses %s = %j', (key, value) => {
    const r = checkWebviewSetting(key, value);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/^expected /);
  });

  it('lists exactly the six settings the panel has controls for', () => {
    expect(Object.keys(WEBVIEW_SETTABLE).sort()).toEqual(
      ['addAccountMethod', 'backupRetention', 'confirmBeforeSwitch', 'maskEmails', 'mode', 'statusBarMode']
    );
  });
});

describe('describeKeyForLog', () => {
  it('keeps normal keys and makes untrusted ones safe and short', () => {
    expect(describeKeyForLog('executablePath')).toBe('executablePath');
    expect(describeKeyForLog('a\nb"c')).toBe('a?b?c');
    expect(describeKeyForLog('x'.repeat(200))).toHaveLength(60);
    expect(describeKeyForLog({})).toBe('object');
    expect(describeKeyForLog(undefined)).toBe('undefined');
  });
});
