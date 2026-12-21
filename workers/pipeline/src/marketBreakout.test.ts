import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@narra/database';
import { evaluateMarketBreakout, scanMarketBreakouts } from './marketBreakout';

const base = {
  blacklisted: false,
  metricAgeMs: 5 * 60_000,
  marketCapUsd: 149_826,
  liquidityUsd: 27_561,
  volume24hUsd: 681_443,
  holderAgeMs: 20 * 60_000,
  holders: 1_054,
  top10Pct: 28.7,
  riskFlags: ['DEV_HOLDING_UNKNOWN'],
  trackedWallets24h: 3,
};

describe('evaluateMarketBreakout', () => {
  it('flags a Rattle Client–like runner via tracked wallets', () => {
    const verdict = evaluateMarketBreakout(base);
    expect(verdict.eligible).toBe(true);
    expect(verdict.trigger).toBe('TRACKED_WALLETS');
    expect(verdict.turnoverRatio).toBeGreaterThanOrEqual(24);
  });

  it('flags an extreme volume breakout even with zero tracked wallets', () => {
    const verdict = evaluateMarketBreakout({ ...base, trackedWallets24h: 0 });
    expect(verdict.eligible).toBe(true);
    expect(verdict.trigger).toBe('EXTREME_VOLUME');
  });

  it('rejects majors, thin liquidity, concentrated holders, blocking risk flags, and stale data', () => {
    expect(evaluateMarketBreakout({ ...base, marketCapUsd: 964_000_000 })).toMatchObject({ eligible: false, reason: 'MARKET_CAP_OUT_OF_RANGE' });
    expect(evaluateMarketBreakout({ ...base, liquidityUsd: 8_000 })).toMatchObject({ eligible: false, reason: 'THIN_LIQUIDITY' });
    expect(evaluateMarketBreakout({ ...base, top10Pct: 68 })).toMatchObject({ eligible: false, reason: 'HIGH_CONCENTRATION' });
    expect(evaluateMarketBreakout({ ...base, riskFlags: ['HONEYPOT'] })).toMatchObject({ eligible: false, reason: 'RISK_BLOCKED' });
    expect(evaluateMarketBreakout({ ...base, holders: 40 })).toMatchObject({ eligible: false, reason: 'FEW_HOLDERS' });
    expect(evaluateMarketBreakout({ ...base, metricAgeMs: 45 * 60_000 })).toMatchObject({ eligible: false, reason: 'METRIC_STALE' });
    expect(evaluateMarketBreakout({ ...base, volume24hUsd: 200_000, trackedWallets24h: 0 })).toMatchObject({ eligible: false, reason: 'NO_BREAKOUT_TRIGGER' });
  });
});

describe('scanMarketBreakouts', () => {
  it('dedupes within 24h and creates WATCH alerts for eligible runners', async () => {
    const now = new Date('2026-12-21T00:00:00.000Z');
    const metricRow = (id: string, symbol: string, vol: number) => ({
      tokenId: id,
      at: new Date(now.getTime() - 2 * 60_000),
      marketCapUsd: 120_000,
      liquidityUsd: 25_000,
      volume24hUsd: vol,
      token: {
        id,
        mint: `${symbol}Mint111111111111111111111111111111111111`,
        symbol,
        name: `${symbol} Token`,
        blacklisted: false,
        holders: [{ holders: 500, top10Pct: 28, at: new Date(now.getTime() - 10 * 60_000) }],
        risk: [{ flags: ['DEV_HOLDING_UNKNOWN'] }],
      },
    });
    const created: unknown[] = [];
    const db = {
      tokenMetric: {
        findMany: vi.fn().mockResolvedValue([
          metricRow('tok-new', 'RATTLE', 680_000),
          metricRow('tok-old', 'SEEN', 620_000),
        ]),
      },
      walletTrade: {
        findMany: vi.fn().mockResolvedValue([
          { tokenId: 'tok-new', walletId: 'w1' },
          { tokenId: 'tok-new', walletId: 'w2' },
        ]),
      },
      alert: {
        findMany: vi.fn().mockResolvedValue([{ refId: 'tok-old' }]),
        create: vi.fn().mockImplementation(async (args: unknown) => {
          created.push(args);
          return args;
        }),
      },
    } as unknown as PrismaClient;

    const summary = await scanMarketBreakouts(db, now);
    expect(summary).toEqual({ scanned: 2, alertsCreated: 1, deduped: 1 });
    expect(created).toHaveLength(1);
    expect((created[0] as { data: { kind: string; refId: string; title: string } }).data).toMatchObject({
      kind: 'MARKET_BREAKOUT',
      refId: 'tok-new',
    });
    expect((created[0] as { data: { title: string } }).data.title).toContain('RATTLE');
  });
});
