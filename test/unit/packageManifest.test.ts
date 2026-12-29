import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TRUSTED_STATUS_BAR_COMMANDS } from '../../src/shared/statusBarModel';
import type { StatusBarMode } from '../../src/shared/messages';
import { checkWebviewSetting, WEBVIEW_SETTABLE } from '../../src/ui/webviewSettings';
import { BACKUP_RETENTION } from '../../src/constants';

interface Manifest {
  version: string;
  contributes: {
    commands: Array<{ command: string; title: string }>;
    keybindings?: Array<{ command: string; key: string; mac?: string }>;
    views: Record<string, Array<{ id: string }>>;
    configuration: {
      properties: Record<
        string,
        {
          type?: string;
          scope?: string;
          default?: unknown;
          enum?: string[];
          enumDescriptions?: string[];
          description?: string;
          markdownDescription?: string;
        }
      >;
    };
  };
}

const root = path.resolve(__dirname, '../..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Manifest;
const extensionSource = fs.readFileSync(path.join(root, 'src/extension.ts'), 'utf8');
const contributed = manifest.contributes.commands.map((c) => c.command);
const registered = [...extensionSource.matchAll(/registerCommand\(\s*'([^']+)'/g)].map((m) => m[1]);

/** Every view contributes a built-in "<viewId>.focus" command. */
const viewFocusCommands = Object.values(manifest.contributes.views)
  .flat()
  .map((v) => `${v.id}.focus`);

// Keep in sync with StatusBarMode in src/shared/messages.ts.
const STATUS_BAR_MODES: readonly StatusBarMode[] = ['minimal', 'quota', 'compactGraph', 'burnRate'];

it('keeps the extension, webview, and lockfile release versions in sync', () => {
  const webview = JSON.parse(fs.readFileSync(path.join(root, 'webview/package.json'), 'utf8'));
  expect(webview.version).toBe(manifest.version);
  for (const file of ['package-lock.json', 'webview/package-lock.json']) {
    const lock = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    expect(lock.version, file).toBe(manifest.version);
    expect(lock.packages[''].version, file).toBe(manifest.version);
  }
});

describe('package.json contributions', () => {
  it('registers every contributed command and contributes every registered one', () => {
    expect([...registered].sort()).toEqual([...contributed].sort());
  });

  it('has no duplicate command ids', () => {
    expect(new Set(contributed).size).toBe(contributed.length);
  });

  it('gives every command a "Switchyard: " title', () => {
    for (const c of manifest.contributes.commands) {
      expect(c.title, c.command).toMatch(/^Switchyard: \S/);
    }
  });

  it('binds keys only to contributed commands, without duplicate keys', () => {
    const bindings = manifest.contributes.keybindings ?? [];
    expect(bindings.map((b) => b.command).sort()).toEqual(
      ['switchyard.cycleNextAccount', 'switchyard.switchAccount'].sort()
    );
    for (const b of bindings) {
      expect(contributed, b.command).toContain(b.command);
    }
    const keys = bindings.map((b) => b.key);
    const macKeys = bindings.map((b) => b.mac ?? b.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(macKeys).size).toBe(macKeys.length);
  });

  it('only trusts status bar tooltip commands that exist', () => {
    for (const cmd of TRUSTED_STATUS_BAR_COMMANDS) {
      expect([...contributed, ...viewFocusCommands], cmd).toContain(cmd);
    }
  });
});

describe('switchyard.statusBarMode setting', () => {
  const prop = manifest.contributes.configuration.properties['switchyard.statusBarMode'];

  it('lists exactly the modes the status bar supports, each with a description', () => {
    expect(prop).toBeDefined();
    expect([...(prop!.enum ?? [])].sort()).toEqual([...STATUS_BAR_MODES].sort());
    expect(prop!.enumDescriptions).toHaveLength(STATUS_BAR_MODES.length);
    expect(prop!.default).toBe('quota');
  });

  it('describes the setting in plain words', () => {
    expect(prop!.description).toBe('Controls what the quota item in the status bar shows.');
  });

  it('is cycled through every mode by switchyard.cycleStatusBarMode', () => {
    const match = extensionSource.match(/const modes: StatusBarMode\[\] = \[([^\]]+)\]/);
    expect(match, 'mode list in cycleStatusBarMode').not.toBeNull();
    const cycled = [...match![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect([...cycled].sort()).toEqual([...STATUS_BAR_MODES].sort());
    expect(cycled[0]).toBe(prop!.default);
  });
});

describe('setting descriptions', () => {
  // Words that make UI text read as generated filler. Inline code (`--disable-telemetry`) is allowed.
  const BANNED = /\b(telemetry|leverage|seamless(ly)?|robust|command center|fleet)\b/i;

  it('avoid filler words outside inline code', () => {
    for (const [key, prop] of Object.entries(manifest.contributes.configuration.properties)) {
      const texts = [prop.description, prop.markdownDescription, ...(prop.enumDescriptions ?? [])];
      for (const text of texts) {
        if (!text) continue;
        expect(text.replace(/`[^`]*`/g, ''), key).not.toMatch(BANNED);
      }
    }
  });
});

describe('settings the panel may change (F8)', () => {
  const props = manifest.contributes.configuration.properties;
  const settingsView = fs.readFileSync(path.join(root, 'webview/src/components/SettingsView.svelte'), 'utf8');
  const sentKeys = [...settingsView.matchAll(/type: 'updateSetting', key: '([^']+)'/g)].map((m) => m[1]);

  it('allows exactly the keys SettingsView sends', () => {
    expect(sentKeys.length).toBeGreaterThan(0);
    expect([...new Set(sentKeys)].sort()).toEqual(Object.keys(WEBVIEW_SETTABLE).sort());
  });

  it('matches package.json for every allowed key, and accepts its default', () => {
    for (const [key, rule] of Object.entries(WEBVIEW_SETTABLE)) {
      const prop = props[`switchyard.${key}`];
      expect(prop, key).toBeDefined();
      if (rule === 'boolean') expect(prop!.type, key).toBe('boolean');
      else if (Array.isArray(rule)) expect([...rule].sort(), key).toEqual([...(prop!.enum ?? [])].sort());
      else expect(prop!.type, key).toBe('number');
      expect(checkWebviewSetting(key, prop!.default).ok, key).toBe(true);
    }
  });

  it('never allows the settings that launch programs or change the sign-in window', () => {
    for (const key of ['executablePath', 'captureWindowArgs', 'captureWindowDisabledExtensions']) {
      expect(props[`switchyard.${key}`], key).toBeDefined();
      expect(Object.keys(WEBVIEW_SETTABLE)).not.toContain(key);
    }
  });
});

describe('Stage 1 settings and wording (E1, W2 to W4)', () => {
  const props = manifest.contributes.configuration.properties as Record<string, Record<string, unknown>>;

  it('limits backupRetention to the same range the code enforces', () => {
    const p = props['switchyard.backupRetention']!;
    expect([p.default, p.minimum, p.maximum]).toEqual([BACKUP_RETENTION.default, BACKUP_RETENTION.min, BACKUP_RETENTION.max]);
    expect(p.scope).toBe('machine');
  });

  it('allows WSL by default and restricts the setting to machine scope', () => {
    expect(props['switchyard.enableWsl']).toMatchObject({ type: 'boolean', default: true, scope: 'machine' });
  });

  it('renames Cycle to Next Best Account but keeps its id and keybinding', () => {
    const cmd = manifest.contributes.commands.find((c) => c.command === 'switchyard.cycleNextAccount');
    expect(cmd?.title).toBe('Switchyard: Switch to Next Account');
    const binding = manifest.contributes.keybindings?.find((b) => b.command === 'switchyard.cycleNextAccount');
    expect([binding?.key, binding?.mac]).toEqual(['ctrl+alt+s', 'cmd+alt+s']);
  });

  it('turns the quota note off by default', () => {
    expect(props['switchyard.suggestBestAccount']!.default).toBe(false);
  });

  it('no longer describes profile mode as side by side', () => {
    const texts = [
      String(props['switchyard.mode']!.description),
      fs.readFileSync(path.join(root, 'README.md'), 'utf8'),
      fs.readFileSync(path.join(root, 'webview/src/components/SettingsView.svelte'), 'utf8'),
    ];
    for (const t of texts) expect(t).not.toMatch(/side[- ]by[- ]side/i);
    expect(String(props['switchyard.mode']!.description)).toContain('keep work and personal accounts apart');
  });

  it('has the README section on Google terms, with the forum links', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    const section = readme.slice(readme.indexOf("## Switching and Google's terms"), readme.indexOf('## Disclaimer'));
    expect(section.length).toBeGreaterThan(100);
    for (const id of ['174378', '201389', '191689', '200536']) expect(section).toContain(id);
    expect(section).toContain('never switches accounts on its own');
  });
});

describe('panel defaults match package.json (F9)', () => {
  const store = fs.readFileSync(path.join(root, 'webview/src/stores/app.svelte.ts'), 'utf8');
  /** 'tokenSwap' -> "tokenSwap", true -> true, 5 -> 5 */
  const literal = (s: string): unknown => JSON.parse(s.trim().replace(/^'(.*)'$/, '"$1"'));

  it.each(['mode', 'addAccountMethod', 'statusBarMode', 'maskEmails', 'confirmBeforeSwitch', 'backupRetention'])(
    '%s starts with the package.json default and falls back to it',
    (key) => {
      const expected = manifest.contributes.configuration.properties[`switchyard.${key}`]!.default;
      const initial = store.match(new RegExp(`let ${key} = \\$state(?:<[^>]+>)?\\(([^)]+)\\);`))?.[1];
      const fallback = store.match(new RegExp(`${key} = data\\.${key} \\?\\? ([^;]+);`))?.[1];
      expect(initial, 'initial value').toBeDefined();
      expect(fallback, 'fallback value').toBeDefined();
      expect(literal(initial!), 'initial value').toEqual(expected);
      expect(literal(fallback!), 'fallback value').toEqual(expected);
    }
  );
});
