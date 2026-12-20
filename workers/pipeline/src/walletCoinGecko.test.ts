import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@narra/database';
import { USDC_MINT, WSOL_MINT, type WalletOnchainTrade } from '@narra/market-data';
import { KNOWN_SERVICE_FUNDERS } from '@narra/smart-money';
import {
  CG_PNL_PREFIX,
  CG_TRENDING_DISCOVERY_LAST_KEY,
  CG_TRENDING_WHALES_KEY,
  coingeckoWalletSourceFromSettings,
  discoverTrendingWhaleCandidates,
  mapCoinGeckoTradeToSwap,
  preScreenCandidatesWithCoinGecko,
  refreshCoinGeckoTransfers,
  summarizeCoinGeckoBalances,
  summarizeCoinGeckoPnl,
} from './walletCoinGecko';

const W1 = '27HFmP7ccLadGswvQfvea4o3juLw75cPF4V6jWpHM3MX';
const W2 = 'GqNqnEoFzjzpCWV3Febyb3ea9BBF9PuaFjRBvH2XArFL';
const T1 = '5h6N7SmvGA5th8J5fWsCzyKBLySdTtKbFbdAgPHtAa71';
const now = new Date('2026-12-12T00:00:00Z');

describe('walletCoinGecko', () => {
  it('returns null when CoinGecko Analyst is disabled or points at public GeckoTerminal', async () => {
    const disabledDb = {
      systemSetting: { findMany: vi.fn(async () => [{ key: 'integrations.coingecko.enabled', value: false }]) },
    } as unknown as Pick<PrismaClient, 'systemSetting'>;
    expect(await coingeckoWalletSourceFromSettings(disabledDb, {})).toBeNull();

    const freeUrlDb = {
      systemSetting: {
        findMany: vi.fn(async () => [
          { key: 'integrations.coingecko.enabled', value: true },
          { key: 'integrations.coingecko.api_key', value: 'cg-key' },
          { key: 'integrations.coingecko.base_url', value: 'https://api.geckoterminal.com/api/v2' },
        ]),
      },
    } as unknown as Pick<PrismaClient, 'systemSetting'>;
    expect(await coingeckoWalletSourceFromSettings(freeUrlDb, {})).toBeNull();

    const proDb = {
      systemSetting: {
        findMany: vi.fn(async () => [
          { key: 'integrations.coingecko.enabled', value: true },
          { key: 'integrations.coingecko.api_key', value: 'cg-key' },
        ]),
      },
    } as unknown as Pick<PrismaClient, 'systemSetting'>;
    expect(await coingeckoWalletSourceFromSettings(proDb, {})).not.toBeNull();
  });

  it('excludes zero-buy airdrop/honeypot outliers when summarizing CoinGecko PnL', () => {
    const summary = summarizeCoinGeckoPnl({
      walletAddress: W1,
      totalRealizedPnlUsd: 7000,
      totalUnrealizedPnlUsd: -150,
      totalTokens: 10,
      tokenStats: [
        {
          network: 'solana', address: T1, name: 'Scam', symbol: 'SCAM', decimals: 6,
          realizedPnlUsd: 7007, unrealizedPnlUsd: null, avgBuyPriceUsd: 0.00001, avgSellPriceUsd: 2,
          totalBuyCount: 2, totalSellCount: 1, totalBuyAmount: 100, totalSellAmount: 100,
          totalBuyUsd: 0.003, totalSellUsd: 7007, // dust buy anomaly
        },
        {
          network: 'solana', address: 'MintA', name: 'A', symbol: 'A', decimals: 6,
          realizedPnlUsd: -250, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 0.5,
          totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 500, totalSellAmount: 500,
          totalBuyUsd: 500, totalSellUsd: 250,
        },
      ],
    }, now);

    expect(summary.organicTokens).toBe(1);
    expect(summary.organicRealizedPnlUsd).toBe(-250);
    expect(summary.verdict).toBe('NEUTRAL'); // totalRealizedPnlUsd > 0 prevents WEAK unless both negative

    const passSummary = summarizeCoinGeckoPnl({
      walletAddress: W1,
      totalRealizedPnlUsd: 600,
      totalUnrealizedPnlUsd: 100,
      totalTokens: 4,
      tokenStats: [
        { network: 'solana', address: 'M1', name: null, symbol: null, decimals: 6, realizedPnlUsd: 300, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 2, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 100, totalSellAmount: 100, totalBuyUsd: 300, totalSellUsd: 600 },
        { network: 'solana', address: 'M2', name: null, symbol: null, decimals: 6, realizedPnlUsd: 250, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 2, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 100, totalSellAmount: 100, totalBuyUsd: 250, totalSellUsd: 500 },
        { network: 'solana', address: 'M3', name: null, symbol: null, decimals: 6, realizedPnlUsd: 50, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 1.5, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 100, totalSellAmount: 100, totalBuyUsd: 100, totalSellUsd: 150 },
      ],
    }, now);
    expect(passSummary.verdict).toBe('PASS');

    // Micro-profit ($0.80) across 3 tokens must NOT pass
    const microSummary = summarizeCoinGeckoPnl({
      walletAddress: W1,
      totalRealizedPnlUsd: 0.8,
      totalUnrealizedPnlUsd: 0,
      totalTokens: 3,
      tokenStats: [
        { network: 'solana', address: 'M1', name: null, symbol: null, decimals: 6, realizedPnlUsd: 0.3, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 1.3, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 1, totalSellAmount: 1, totalBuyUsd: 1, totalSellUsd: 1.3 },
        { network: 'solana', address: 'M2', name: null, symbol: null, decimals: 6, realizedPnlUsd: 0.3, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 1.3, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 1, totalSellAmount: 1, totalBuyUsd: 1, totalSellUsd: 1.3 },
        { network: 'solana', address: 'M3', name: null, symbol: null, decimals: 6, realizedPnlUsd: 0.2, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 1.2, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 1, totalSellAmount: 1, totalBuyUsd: 1, totalSellUsd: 1.2 },
      ],
    }, now);
    expect(microSummary.verdict).toBe('NEUTRAL');

    // Negative organic PnL <= -$50 across >= 3 organic tokens is WEAK even if raw airdrop total is positive
    const negOrganicSummary = summarizeCoinGeckoPnl({
      walletAddress: W1,
      totalRealizedPnlUsd: 500,
      totalUnrealizedPnlUsd: 0,
      totalTokens: 4,
      tokenStats: [
        { network: 'solana', address: T1, name: null, symbol: null, decimals: 6, realizedPnlUsd: 560, unrealizedPnlUsd: null, avgBuyPriceUsd: 0, avgSellPriceUsd: 1, totalBuyCount: 0, totalSellCount: 1, totalBuyAmount: 0, totalSellAmount: 560, totalBuyUsd: 0, totalSellUsd: 560 },
        { network: 'solana', address: 'M1', name: null, symbol: null, decimals: 6, realizedPnlUsd: -25, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 0.5, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 50, totalSellAmount: 50, totalBuyUsd: 50, totalSellUsd: 25 },
        { network: 'solana', address: 'M2', name: null, symbol: null, decimals: 6, realizedPnlUsd: -20, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 0.6, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 50, totalSellAmount: 50, totalBuyUsd: 50, totalSellUsd: 30 },
        { network: 'solana', address: 'M3', name: null, symbol: null, decimals: 6, realizedPnlUsd: -15, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 0.7, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 50, totalSellAmount: 50, totalBuyUsd: 50, totalSellUsd: 35 },
      ],
    }, now);
    expect(negOrganicSummary.verdict).toBe('WEAK');

    // High-volume micro-spray (>= 10 organic tokens with <= $5 realized PnL) is WEAK
    const spraySummary = summarizeCoinGeckoPnl({
      walletAddress: W1,
      totalRealizedPnlUsd: 2,
      totalUnrealizedPnlUsd: 0,
      totalTokens: 10,
      tokenStats: Array.from({ length: 10 }, (_, idx) => ({
        network: 'solana', address: `Spray${idx}`, name: null, symbol: null, decimals: 6,
        realizedPnlUsd: 0.2, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 1.02,
        totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 10, totalSellAmount: 10, totalBuyUsd: 10, totalSellUsd: 10.2,
      })),
    }, now);
    expect(spraySummary.verdict).toBe('WEAK');
  });

  it('pre-screens candidates with strict cache reuse and per-cycle cap', async () => {
    const stored = new Map<string, unknown>([
      [`${CG_PNL_PREFIX}${W1}`, {
        version: 1, checkedAt: new Date(+now - 60_000).toISOString(),
        totalRealizedPnlUsd: 500, totalUnrealizedPnlUsd: 0, totalTokens: 6,
        organicTokens: 4, profitableOrganicTokens: 3, organicRealizedPnlUsd: 400, verdict: 'PASS',
      }],
    ]);
    const db = {
      systemSetting: {
        findMany: vi.fn(async ({ where }: { where: { key: { in: string[] } } }) =>
          where.key.in.flatMap((k) => stored.has(k) ? [{ key: k, value: stored.get(k) }] : [])),
        upsert: vi.fn(async ({ where, create }: { where: { key: string }; create: { value: unknown } }) => {
          stored.set(where.key, create.value);
          return { key: where.key, value: create.value };
        }),
      },
    } as unknown as Pick<PrismaClient, 'systemSetting'>;

    const getWalletPnl = vi.fn(async (addr: string) => ({
      walletAddress: addr, totalRealizedPnlUsd: -400, totalUnrealizedPnlUsd: 0, totalTokens: 8,
      tokenStats: [{ network: 'solana', address: T1, name: null, symbol: null, decimals: 6, realizedPnlUsd: -400, unrealizedPnlUsd: null, avgBuyPriceUsd: 1, avgSellPriceUsd: 0.2, totalBuyCount: 1, totalSellCount: 1, totalBuyAmount: 500, totalSellAmount: 500, totalBuyUsd: 500, totalSellUsd: 100 }],
    }));

    const res = await preScreenCandidatesWithCoinGecko(db, { getWalletPnl }, [W1, W2, 'ExtraWallet11111111111111111111111111111111'], now, 1);
    expect(getWalletPnl).toHaveBeenCalledTimes(1);
    expect(getWalletPnl).toHaveBeenCalledWith(W2);
    expect(res.summaries.get(W1)?.verdict).toBe('PASS');
    expect(res.summaries.get(W2)?.verdict).toBe('WEAK');
    expect(res.fetched).toBe(1);
  });

  it('maps WSOL and USDC/USDT swaps while skipping anomalous or non-quoted token-to-token swaps', () => {
    const base: WalletOnchainTrade = {
      id: 'id1', poolAddress: 'P1', poolDex: 'pumpswap', blockNumber: 100,
      at: '2026-12-11T23:00:00.000Z', txHash: 'S'.repeat(88), txFromAddress: W1,
      kind: 'buy', fromTokenAddress: WSOL_MINT, toTokenAddress: T1,
      fromTokenAmount: 1.5, toTokenAmount: 3000, priceFromUsd: 100, priceToUsd: 0.05, volumeUsd: 150, isAnomalous: false,
    };

    expect(mapCoinGeckoTradeToSwap(base, W1, 100)).toMatchObject({
      wallet: W1, mint: T1, side: 'BUY', amountSol: 1.5, tokenAmount: 3000,
    });

    // USDC-quoted SELL converted via contemporaneous SOL/USD
    expect(mapCoinGeckoTradeToSwap({
      ...base,
      kind: 'sell', fromTokenAddress: T1, toTokenAddress: USDC_MINT,
      fromTokenAmount: 1000, toTokenAmount: 200, volumeUsd: 200,
    }, W1, 100)).toMatchObject({
      wallet: W1, mint: T1, side: 'SELL', amountSol: 2, tokenAmount: 1000,
    });

    // Anomalous or unquoted token-to-token swaps are skipped
    expect(mapCoinGeckoTradeToSwap({ ...base, isAnomalous: true }, W1, 100)).toBeNull();
    expect(mapCoinGeckoTradeToSwap({ ...base, fromTokenAddress: T1, toTokenAddress: 'OtherToken111111111111111111111111111111111' }, W1, 100)).toBeNull();
  });

  it('filters dust holdings, keeps liquid/valuable SPL tokens, and flags concentrated pool-size holdings', () => {
    const summary = summarizeCoinGeckoBalances({
      walletAddress: W1,
      totalValueUsd: 502_700,
      totalHoldings: 4,
      lastUpdatedAt: '2026-12-11T23:55:00Z',
      balances: [
        { network: 'solana', address: '11111111111111111111111111111111', tokenType: 'native', name: 'Solana', symbol: 'SOL', decimals: 9, coingeckoCoinId: 'solana', balanceRaw: '1000000000', balance: 10, priceUsd: 100, valueUsd: 1000, h24PriceChangePct: 2, totalReserveUsd: 1e9 },
        { network: 'solana', address: T1, tokenType: 'spl', name: 'PerpUp', symbol: 'PERPUP', decimals: 6, coingeckoCoinId: null, balanceRaw: '500', balance: 500, priceUsd: 1.4, valueUsd: 700, h24PriceChangePct: 12, totalReserveUsd: 25000 },
        { network: 'solana', address: 'FarmMint11111111111111111111111111111111111', tokenType: 'spl', name: 'Farm', symbol: 'FARM', decimals: 6, coingeckoCoinId: null, balanceRaw: '500000000', balance: 500_000_000, priceUsd: 0.001, valueUsd: 500_000, h24PriceChangePct: 0, totalReserveUsd: 510_000 },
        { network: 'solana', address: 'DustMint11111111111111111111111111111111111', tokenType: 'spl', name: 'Spam', symbol: 'SPAM', decimals: 6, coingeckoCoinId: null, balanceRaw: '1', balance: 1, priceUsd: 0.0001, valueUsd: 0.0001, h24PriceChangePct: 0, totalReserveUsd: 1 },
      ],
    }, now);

    expect(summary.solBalance).toBe(10);
    expect(summary.concentratedHoldings).toBe(1);
    expect(summary.holdings).toHaveLength(2);
    expect(summary.holdings[0]).toMatchObject({ mint: 'FarmMint11111111111111111111111111111111111', valueUsd: 500_000 });
    expect(summary.holdings[1]).toMatchObject({ mint: T1, symbol: 'PERPUP', valueUsd: 700 });
  });

  it('skips KNOWN_SERVICE_FUNDERS and sub-0.001 SOL dust transfers when linking transfer clusters', async () => {
    const cexAddr = [...KNOWN_SERVICE_FUNDERS][0]!;
    const upsertedRels: unknown[] = [];
    const db = {
      $queryRaw: vi.fn(async () => [{ id: 'w1', address: W1 }]),
      trackedWallet: {
        findMany: vi.fn(async () => [
          { id: 'w1', address: W1 },
          { id: 'w2', address: W2 },
          { id: 'w-cex', address: cexAddr },
        ]),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      walletTrade: { findMany: vi.fn(async () => []) },
      walletRelationship: {
        upsert: vi.fn(async (args: unknown) => { upsertedRels.push(args); return args; }),
        findMany: vi.fn(async () => [{ fromId: 'w1', toId: 'w2', confidence: 'HIGH' }]),
      },
      walletCluster: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
        create: vi.fn(async () => ({})),
      },
      systemSetting: { upsert: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    } as unknown as PrismaClient;

    const getWalletTransfers = vi.fn(async () => ({
      nextCursor: null,
      transfers: [
        // CEX address must be skipped
        { id: '1', blockNumber: 1, txHash: 'tx1', direction: 'in' as const, tokenAddress: WSOL_MINT, amountRaw: '1000000000', amount: 1, at: now.toISOString(), fromAddress: cexAddr, toAddress: W1, name: 'SOL', symbol: 'SOL', decimals: 9 },
        // Dust SOL ping (< 0.001 SOL) must be skipped
        { id: '2', blockNumber: 2, txHash: 'tx2', direction: 'in' as const, tokenAddress: '11111111111111111111111111111111', amountRaw: '5000', amount: 0.000005, at: now.toISOString(), fromAddress: W2, toAddress: W1, name: 'SOL', symbol: 'SOL', decimals: 9 },
        // Legit transfer between W1 and W2 must link
        { id: '3', blockNumber: 3, txHash: 'tx3', direction: 'out' as const, tokenAddress: WSOL_MINT, amountRaw: '500000000', amount: 0.5, at: now.toISOString(), fromAddress: W1, toAddress: W2, name: 'SOL', symbol: 'SOL', decimals: 9 },
      ],
    }));

    const out = await refreshCoinGeckoTransfers(db, { getWalletTransfers }, now);
    expect(out.relationshipsCreated).toBe(1);
    expect(upsertedRels).toHaveLength(1);
    expect(upsertedRels[0]).toMatchObject({ where: { fromId_toId_kind: { fromId: 'w1', toId: 'w2', kind: 'TRANSFER' } } });
  });

  it('discovers profitable trending-pool whales, excludes MEV bots and negative PnL, and respects cooldown', async () => {
    const W3 = 'GJvewfRjqTUPtx6WsBSUnaFbdgXwgXnWfpDyLm65T4YA';
    const stored = new Map<string, unknown>();
    const candidates = new Map<string, unknown>();
    const db = {
      systemSetting: {
        findUnique: vi.fn(async ({ where }: { where: { key: string } }) => stored.has(where.key) ? { key: where.key, value: stored.get(where.key) } : null),
        findMany: vi.fn(async ({ where }: { where: { key: { in: string[] } } }) => where.key.in.flatMap((k) => stored.has(k) ? [{ key: k, value: stored.get(k) }] : [])),
        upsert: vi.fn(async ({ where, create }: { where: { key: string }; create: { value: unknown } }) => { stored.set(where.key, create.value); return { key: where.key, value: create.value }; }),
      },
      trackedWallet: { findMany: vi.fn(async () => []) },
      walletCandidate: {
        findMany: vi.fn(async () => []),
        findUnique: vi.fn(async ({ where }: { where: { address: string } }) => candidates.get(where.address) ?? null),
        upsert: vi.fn(async ({ where, create }: { where: { address: string }; create: unknown }) => { candidates.set(where.address, create); return create; }),
      },
    } as unknown as PrismaClient;

    const getTrendingPools = vi.fn(async () => [{ poolAddress: 'pool1', baseTokenAddress: T1, baseSymbol: 'ALPHA', pairName: 'ALPHA / SOL', dexName: 'Raydium', liquidityUsd: 100_000 }]);
    const getPoolRecentTrades = vi.fn(async () => [
      { walletAddress: W1, kind: 'buy' as const, volumeUsd: 2_500, timestamp: now.toISOString(), txHash: 'tx1' },
      { walletAddress: W2, kind: 'buy' as const, volumeUsd: 4_000, timestamp: now.toISOString(), txHash: 'tx2' },
      { walletAddress: W3, kind: 'buy' as const, volumeUsd: 1_200, timestamp: now.toISOString(), txHash: 'tx3' },
    ]);
    const getWalletPnl = vi.fn(async (addr: string) => {
      if (addr === W1) return { walletAddress: addr, totalRealizedPnlUsd: 45_000, totalUnrealizedPnlUsd: 5_000, totalTokens: 30, tokenStats: [{ network: 'solana', address: T1, name: null, symbol: null, decimals: 6, realizedPnlUsd: 45_000, unrealizedPnlUsd: 5_000, avgBuyPriceUsd: 1, avgSellPriceUsd: 2, totalBuyCount: 2, totalSellCount: 2, totalBuyAmount: 10, totalSellAmount: 10, totalBuyUsd: 20_000, totalSellUsd: 65_000 }] };
      if (addr === W2) return { walletAddress: addr, totalRealizedPnlUsd: 90_000, totalUnrealizedPnlUsd: 0, totalTokens: 4_000, tokenStats: [] }; // MEV bot excluded
      return { walletAddress: addr, totalRealizedPnlUsd: -2_000, totalUnrealizedPnlUsd: 0, totalTokens: 10, tokenStats: [] }; // negative PnL excluded
    });

    const first = await discoverTrendingWhaleCandidates(db, { getTrendingPools, getPoolRecentTrades, getWalletPnl }, now);
    expect(first).toMatchObject({ poolsScanned: 1, checked: 3, discovered: 1, errors: 0 });
    expect(candidates.has(W1)).toBe(true);
    expect(candidates.has(W2)).toBe(false);
    expect(candidates.has(W3)).toBe(false);
    expect(stored.has(CG_TRENDING_WHALES_KEY)).toBe(true);
    expect(stored.has(CG_TRENDING_DISCOVERY_LAST_KEY)).toBe(true);

    const second = await discoverTrendingWhaleCandidates(db, { getTrendingPools, getPoolRecentTrades, getWalletPnl }, new Date(+now + 5 * 60_000));
    expect(second.skipped).toBe('COOLDOWN');
    expect(getTrendingPools).toHaveBeenCalledTimes(1);
  });
});
