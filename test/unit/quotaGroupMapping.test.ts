import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { classifyQuotaGroup, classifyQuotaWindow, QuotaCollector } from '../../src/quota/QuotaCollector';
import { isPlanTierCompatible, readBuckets } from '../../src/shared/quotaRules';
import { buildStatusBarPresentation } from '../../src/shared/statusBarModel';
import { writeSyntheticDb } from '../fixtures/makeDb';

/* eslint-disable @typescript-eslint/no-explicit-any */
const parseSummary = (dto: unknown, tier = 'Google AI Pro', collector: any = new QuotaCollector()) =>
  collector.parseQuotaSummaryResponse(dto, tier, 'live');
const parseStatus = (status: unknown) => (new QuotaCollector() as any).parseUserStatusResponse(status, 'live');

describe('classifyQuotaGroup', () => {
  it.each([
    [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-weekly' }] }, 'gemini'],
    [{ displayName: 'Google models', buckets: [{ bucketId: 'gemini-5h' }] }, 'gemini'],
    [{ displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-weekly' }] }, 'claudeGpt'],
    [{ displayName: 'Partner models', buckets: [{ bucketId: '3p-weekly' }] }, 'claudeGpt'],
    [{ displayName: 'Partner models', buckets: [{ bucketId: 'third_party-5h' }] }, 'claudeGpt'],
    [{ displayName: 'Gemini Models' }, 'gemini'],
    [{ displayName: 'Third-party (3P) Models' }, 'claudeGpt'],
    [{ displayName: 'Something new', buckets: [{ bucketId: 'x-weekly' }] }, undefined],
  ])('%j is %s', (group, expected) => {
    expect(classifyQuotaGroup(group)).toBe(expected);
  });

  it('prefers the bucket id over a misleading display name', () => {
    expect(classifyQuotaGroup({ displayName: 'Gemini and Claude', buckets: [{ bucketId: '3p-weekly' }] })).toBe(
      'claudeGpt'
    );
  });
});

describe('classifyQuotaWindow', () => {
  it.each([
    [{ window: 'weekly' }, 'weekly'],
    [{ window: '7d' }, 'weekly'],
    [{ bucketId: 'gemini-weekly' }, 'weekly'],
    [{ window: '5h' }, 'fiveHour'],
    [{ window: 'five_hour' }, 'fiveHour'],
    [{ bucketId: 'gemini-rolling-5h' }, 'fiveHour'],
    [{ window: 'daily', bucketId: 'gemini-daily' }, undefined],
  ])('%j is %s', (bucket, expected) => {
    expect(classifyQuotaWindow(bucket)).toBe(expected);
  });
});

describe('RetrieveUserQuotaSummary mapping', () => {
  it('maps a renamed Claude group by its 3p bucket ids', () => {
    const q = parseSummary({
      groups: [
        { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.8 }] },
        { displayName: 'Partner models', buckets: [{ bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.5 }] },
      ],
    });
    expect(q.claudeGpt.weekly.remainingPercent).toBe(50);
    expect(q.gemini.weekly.remainingPercent).toBe(80);
  });

  it('gives an unrecognised second group the remaining key', () => {
    const q = parseSummary({
      groups: [
        { displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.8 }] },
        { displayName: 'Other models', buckets: [{ window: 'weekly', remainingFraction: 0.3 }] },
      ],
    });
    expect(q.claudeGpt.weekly.remainingPercent).toBe(30);
  });

  it('treats a missing Claude group as unknown, not 0%', () => {
    const q = parseSummary({
      groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-weekly', remainingFraction: 0.8 }] }],
    });
    expect(q.claudeGpt.weekly).toBeUndefined();
    expect(q.claudeGpt.weeklyRemaining).toBeUndefined();
    expect(readBuckets(q, 'Google AI Pro').filter((b) => b.group === 'claudeGpt')).toEqual([]);

    const account = { id: 'a', email: 'a@example.com', addedAt: 1, plan: 'Google AI Pro', quota: q } as any;
    const view = buildStatusBarPresentation([account], 'a', false, { now: Date.now() });
    expect(view.quotaItem.severity).toBe('none'); // used to be 'error' from a made-up 0%
    expect(view.quotaItem.text).toBe('$(pulse) Gem 80%');
  });

  it('reads a present bucket without a fraction as 0% (proto3 drops zero), but only with a reset time', () => {
    const q = parseSummary({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-weekly', window: 'weekly', resetTime: '2026-12-06T00:00:00Z' },
            { bucketId: 'gemini-5h', window: '5h' },
          ],
        },
      ],
    });
    expect(q.gemini.weekly.remainingPercent).toBe(0);
    expect(q.gemini.fiveHour.remainingPercent).toBeUndefined();
  });

  it('keeps the lower value when two groups are both Gemini', () => {
    const q = parseSummary({
      groups: [
        { displayName: 'Gemini Pro', buckets: [{ bucketId: 'gemini-pro-weekly', window: 'weekly', remainingFraction: 0.7 }] },
        { displayName: 'Gemini Flash', buckets: [{ bucketId: 'gemini-flash-weekly', window: 'weekly', remainingFraction: 0.2 }] },
        { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.9 }] },
      ],
    });
    expect(q.gemini.weekly.remainingPercent).toBe(20);
    expect(q.claudeGpt.weekly.remainingPercent).toBe(90);
  });

  it('prefers an enabled bucket over a disabled one for the same window', () => {
    const q = parseSummary({
      groups: [
        {
          displayName: 'Claude and GPT models',
          buckets: [
            { bucketId: '3p-5h', window: '5h', remainingFraction: 0, disabled: true },
            { bucketId: '3p-5h-b', window: '5h', remainingFraction: 0.6 },
          ],
        },
      ],
    });
    expect(q.claudeGpt.fiveHour.disabled).toBe(false);
    expect(q.claudeGpt.fiveHour.remainingPercent).toBe(60);
  });

  it('logs an unrecognised group or window once per session', () => {
    const debug = vi.fn();
    const collector = new QuotaCollector({ debug, info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any);
    const dto = {
      groups: [
        { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-daily', window: 'daily', remainingFraction: 1 }] },
        { displayName: 'Claude and GPT models', buckets: [] },
        { displayName: 'Image models', buckets: [] },
      ],
    };
    parseSummary(dto, 'Google AI Pro', collector);
    parseSummary(dto, 'Google AI Pro', collector);
    const lines = debug.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('group "Image models"'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('window "daily"'))).toHaveLength(1);
  });
});

describe('GetUserStatus fallback', () => {
  const reset = '2026-12-06T00:00:00Z';

  it('uses the lowest model of each group, whatever the order', () => {
    const q = parseStatus({
      userTier: { name: 'Google AI Pro' },
      cascadeModelConfigData: {
        clientModelConfigs: [
          { label: 'Claude Opus 4.6', quotaInfo: { remainingFraction: 0.9, resetTime: reset } },
          { label: 'Gemini 3.8 Flash', quotaInfo: { remainingFraction: 0.8, resetTime: reset } },
          { label: 'GPT-OSS 120B', quotaInfo: { remainingFraction: 0.4, resetTime: reset } },
          { label: 'Gemini 4 Pro', quotaInfo: { remainingFraction: 0.6, resetTime: reset } },
          { label: 'Claude Sonnet 4.6', quotaInfo: { remainingFraction: 0.7, resetTime: reset } },
        ],
      },
    });
    expect(q.gemini.weekly.remainingPercent).toBe(60);
    expect(q.claudeGpt.weekly.remainingPercent).toBe(40);
  });

  it('does not invent a Gemini 5h bucket by copying the weekly value', () => {
    const q = parseStatus({
      userTier: { name: 'Google AI Pro' },
      cascadeModelConfigData: { clientModelConfigs: [{ label: 'Gemini', quotaInfo: { remainingFraction: 0.5, resetTime: reset } }] },
    });
    expect(q.gemini.fiveHour).toBeUndefined();
    expect(q.gemini.rolling5hRemaining).toBeUndefined();
    expect(readBuckets(q, 'Google AI Pro').map((b) => `${b.group}.${b.window}`)).toEqual(['gemini.weekly']);
    // Still accepted for a Pro account, and still rejected for a Starter account (paid tier name).
    expect(isPlanTierCompatible('Google AI Pro', q)).toBe(true);
    expect(isPlanTierCompatible('Antigravity Starter', q)).toBe(false);
  });

  it('treats a Claude/GPT model with a reset but no fraction as 0%, and no Claude/GPT model as unknown', () => {
    const empty = parseStatus({
      userTier: { name: 'Google AI Pro' },
      cascadeModelConfigData: {
        clientModelConfigs: [
          { label: 'Gemini', quotaInfo: { remainingFraction: 0.5, resetTime: reset } },
          { label: 'Claude Opus', quotaInfo: { resetTime: reset } },
        ],
      },
    });
    expect(empty.claudeGpt.weekly.remainingPercent).toBe(0);

    const none = parseStatus({
      userTier: { name: 'Google AI Pro' },
      cascadeModelConfigData: { clientModelConfigs: [{ label: 'Gemini', quotaInfo: { remainingFraction: 0.5, resetTime: reset } }] },
    });
    expect(none.claudeGpt.weekly).toBeUndefined();
    expect(none.claudeGpt.weeklyRemaining).toBeUndefined();
  });
});

describe('state.vscdb fallback', () => {
  // Minimal protobuf writer for the userStatus layout loadFromDb reads.
  const varint = (n: number) => {
    const out: number[] = [];
    while (n > 0x7f) {
      out.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    out.push(n);
    return Buffer.from(out);
  };
  const len = (field: number, body: Buffer) => Buffer.concat([varint((field << 3) | 2), varint(body.length), body]);
  const float = (field: number, v: number) => {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v, 0);
    return Buffer.concat([varint((field << 3) | 5), b]);
  };
  const modelConfig = (label: string, fraction?: number, resetSec?: number) => {
    const quotaInfo = Buffer.concat([
      fraction === undefined ? Buffer.alloc(0) : float(1, fraction),
      resetSec === undefined ? Buffer.alloc(0) : len(2, Buffer.concat([varint((1 << 3) | 0), varint(resetSec)])),
    ]);
    return len(1, Buffer.concat([len(1, Buffer.from(label)), len(15, quotaInfo)]));
  };
  async function decode(configs: Buffer[], tier = 'Google AI Pro') {
    const inner = Buffer.concat([len(33, Buffer.concat(configs)), len(36, len(2, Buffer.from(tier)))]);
    const outer = Buffer.concat([Buffer.from('userStatusSentinelKey'), Buffer.from([0x12, 0x40]), Buffer.from(inner.toString('base64'))]);
    const tmp = path.join(os.tmpdir(), `switchyard-quota-map-${process.pid}-${Date.now()}.vscdb`);
    try {
      await writeSyntheticDb(tmp, { 'antigravityUnifiedStateSync.userStatus': outer.toString('base64') });
      return await (new QuotaCollector() as any).loadFromDb(tmp);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  const resetSec = Math.floor(Date.parse('2026-12-06T00:00:00Z') / 1000);

  it('decodes the Claude + GPT value instead of always storing 0%', async () => {
    const q = await decode([modelConfig('gemini-3.8-flash', 0.75, resetSec), modelConfig('claude-opus-4-6', 0.4, resetSec)]);
    expect(q.gemini.weekly.remainingPercent).toBe(75);
    expect(q.claudeGpt.weekly.remainingPercent).toBe(40);
    expect(q.claudeGpt.weeklyRemaining).toBe(40);
    expect(q.gemini.fiveHour).toBeUndefined(); // no copied 5h value
  });

  it('leaves values it could not decode unknown instead of 100% or 0%', async () => {
    const q = await decode([modelConfig('gpt-oss-120b', undefined, resetSec)]);
    expect(q.gemini.weekly).toBeUndefined(); // used to be a made-up 100%
    expect(q.gemini.weeklyRemaining).toBeUndefined();
    expect(q.claudeGpt.weekly.remainingPercent).toBe(0); // has a reset time but no fraction: none left
  });

  it('keeps an explicit disabled 5h bucket on Starter', async () => {
    const q = await decode([modelConfig('gemini-3.8-flash', 0.5, resetSec)], 'Antigravity Starter Quota');
    expect(q.gemini.fiveHour).toEqual({ disabled: true });
    expect(isPlanTierCompatible('Antigravity Starter', q)).toBe(true);
  });
});
