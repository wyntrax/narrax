import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@narra/database';
import type { WalletOnchainSource } from '@narra/market-data';
import { buildInstantWalletProfile, clearWalletLookupCache } from './walletLookup';
import { registerWalletResearchRoutes } from './walletResearch';

const ADDR = 'GJvewfRjqTUPtx6WsBSUnaFbdgXwgXnWfpDyLm65T4YA';
const NOW = new Date('2026-12-20T12:00:00.000Z');

describe('buildInstantWalletProfile', () => {
  it('scores profitable whale as SMART_WHALE', () => {
    const p = buildInstantWalletProfile(
      ADDR,
      { walletAddress: ADDR, totalValueUsd: 250_000, totalHoldings: 2, lastUpdatedAt: null, balances: [{ network: 'solana', address: ADDR, tokenType: 'spl', name: 'Token', symbol: 'TOK', decimals: 6, coingeckoCoinId: null, balanceRaw: null, balance: 100, priceUsd: 2500, valueUsd: 250_000, h24PriceChangePct: 5, totalReserveUsd: 1_000_000 }] },
      { walletAddress: ADDR, totalRealizedPnlUsd: 120_000, totalUnrealizedPnlUsd: 10_000, totalTokens: 40, tokenStats: [{ network: 'solana', address: ADDR, name: 'Token', symbol: 'TOK', decimals: 6, realizedPnlUsd: 120_000, unrealizedPnlUsd: 10_000, avgBuyPriceUsd: 1, avgSellPriceUsd: 2, totalBuyCount: 5, totalSellCount: 5, totalBuyAmount: 10, totalSellAmount: 10, totalBuyUsd: 50_000, totalSellUsd: 170_000 }] },
      { trades: [], nextCursor: null },
      NOW,
    );
    expect(p.archetype).toBe('SMART_WHALE');
    expect(p.smartScore).toBe(98);
    expect(p.winRatePct).toBe(100);
    expect(p.holdings).toHaveLength(1);
    expect(p.topPnlTokens).toHaveLength(1);
  });

  it('classifies high-token-count wallet as MEV_ARB_BOT', () => {
    const p = buildInstantWalletProfile(
      ADDR,
      { walletAddress: ADDR, totalValueUsd: 50_000, totalHoldings: 1, lastUpdatedAt: null, balances: [] },
      { walletAddress: ADDR, totalRealizedPnlUsd: 80_000, totalUnrealizedPnlUsd: 0, totalTokens: 6_500, tokenStats: [] },
      null,
      NOW,
    );
    expect(p.archetype).toBe('MEV_ARB_BOT');
    expect(p.winRatePct).toBeNull();
  });

  it('returns FRESH_WALLET when upstream sections are empty', () => {
    const p = buildInstantWalletProfile(ADDR, null, null, null, NOW);
    expect(p.archetype).toBe('FRESH_WALLET');
    expect(p.smartScore).toBe(50);
    expect(p.winRatePct).toBeNull();
  });
});

describe('GET /v1/smart-money/lookup/:address', () => {
  beforeEach(() => clearWalletLookupCache());

  function build(source: WalletOnchainSource | null) {
    const db = {
      user: { findUnique: async () => ({ id: 'u1', privyUserId: 'u1', isAdmin: false }) },
      trackedWallet: { findUnique: async () => ({ active: true, label: 'Alpha Whale', researchReview: 'APPROVED' }) },
      token: { findMany: async () => [] },
    } as unknown as PrismaClient;
    const app = Fastify();
    registerWalletResearchRoutes(app, {
      db,
      verifier: { verify: async () => ({ privyUserId: 'u1' }) },
      now: () => NOW,
      walletLookupSource: async () => source,
    });
    return app;
  }

  it('rejects invalid addresses with 400 and returns 503 when source is unavailable', async () => {
    const app = build(null);
    try {
      const bad = await app.inject({ url: '/v1/smart-money/lookup/not-a-solana-address', headers: { authorization: 'Bearer tok' } });
      expect(bad.statusCode).toBe(400);
      const off = await app.inject({ url: `/v1/smart-money/lookup/${ADDR}`, headers: { authorization: 'Bearer tok' } });
      expect(off.statusCode).toBe(503);
      expect(off.json().error).toBe('WALLET_LOOKUP_UNAVAILABLE');
    } finally {
      await app.close();
    }
  });

  it('fetches profile once and serves subsequent request from 60s cache', async () => {
    const getWalletBalances = vi.fn(async () => ({ walletAddress: ADDR, totalValueUsd: 75_000, totalHoldings: 1, lastUpdatedAt: null, balances: [] }));
    const getWalletPnl = vi.fn(async () => ({ walletAddress: ADDR, totalRealizedPnlUsd: 25_000, totalUnrealizedPnlUsd: 5_000, totalTokens: 12, tokenStats: [] }));
    const getWalletTrades = vi.fn(async () => ({ trades: [], nextCursor: null }));
    const source: WalletOnchainSource = { name: 'mock', getWalletBalances, getWalletPnl, getWalletTrades, getWalletTransfers: vi.fn() };
    const app = build(source);
    try {
      const first = await app.inject({ url: `/v1/smart-money/lookup/${ADDR}`, headers: { authorization: 'Bearer tok' } });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ address: ADDR, archetype: 'ALPHA_TRADER', cached: false, tracked: { active: true, label: 'Alpha Whale' } });

      const second = await app.inject({ url: `/v1/smart-money/lookup/${ADDR}`, headers: { authorization: 'Bearer tok' } });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({ address: ADDR, cached: true });
      expect(getWalletBalances).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
