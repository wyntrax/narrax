import { describe, expect, it } from 'vitest';
import { evaluateCloneShield } from './cloneShield';

const now = new Date('2026-12-20T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(+now - h * 3_600_000).toISOString();

describe('evaluateCloneShield', () => {
  it('flags a potential copycat when a rival pool has >= 3x deeper liquidity and >= $25k', () => {
    const report = evaluateCloneShield(
      { mint: 'clone-mint', symbol: 'ALPHA', name: 'Alpha Fake', liquidityUsd: 8_000, pairCreatedAt: hoursAgo(2), dexId: 'pumpfun' },
      [{ mint: 'real-mint', symbol: 'alpha', name: 'Alpha Real', liquidityUsd: 90_000, pairCreatedAt: hoursAgo(48), dexId: 'raydium' }],
      now,
    );
    expect(report.status).toBe('POTENTIAL_CLONE');
    expect(report.isPotentialClone).toBe(true);
    expect(report.liquidityRatio).toBeCloseTo(11.3, 1);
    expect(report.canonical?.mint).toBe('real-mint');
    expect(report.reason).toContain('raydium');
  });

  it('flags a copycat when rival is >= 1.5x deeper and much older (>2x pool age)', () => {
    const report = evaluateCloneShield(
      { mint: 'new-mint', symbol: 'BETA', name: 'Beta New', liquidityUsd: 20_000, pairCreatedAt: hoursAgo(4), dexId: 'raydium' },
      [{ mint: 'old-mint', symbol: 'BETA', name: 'Beta OG', liquidityUsd: 35_000, pairCreatedAt: hoursAgo(40), dexId: 'raydium' }],
      now,
    );
    expect(report.status).toBe('POTENTIAL_CLONE');
    expect(report.canonical?.mint).toBe('old-mint');
  });

  it('marks the deepest pool canonical when competing pools are shallower', () => {
    const report = evaluateCloneShield(
      { mint: 'real-mint', symbol: 'GAMMA', name: 'Gamma Real', liquidityUsd: 120_000, pairCreatedAt: hoursAgo(48), dexId: 'raydium' },
      [{ mint: 'small-mint', symbol: 'GAMMA', name: 'Gamma Small', liquidityUsd: 10_000, pairCreatedAt: hoursAgo(5), dexId: 'meteora' }],
      now,
    );
    expect(report.status).toBe('CANONICAL');
    expect(report.isPotentialClone).toBe(false);
    expect(report.competingCount).toBe(1);
    expect(report.canonical).toBeNull();
  });

  it('skips generic quote symbols and reports NO_RIVALS', () => {
    const report = evaluateCloneShield(
      { mint: 'usdc-1', symbol: 'USDC', name: 'USD Coin', liquidityUsd: 5_000, pairCreatedAt: hoursAgo(1), dexId: 'raydium' },
      [{ mint: 'usdc-2', symbol: 'USDC', name: 'USD Coin 2', liquidityUsd: 500_000, pairCreatedAt: hoursAgo(100), dexId: 'raydium' }],
      now,
    );
    expect(report.status).toBe('NO_RIVALS');
    expect(report.competingCount).toBe(0);
  });
});
