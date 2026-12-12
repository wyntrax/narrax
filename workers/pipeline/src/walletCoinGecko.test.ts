import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@narra/database';
import { USDC_MINT, WSOL_MINT, type WalletOnchainTrade } from '@narra/market-data';
import {
  CG_PNL_PREFIX,
  coingeckoWalletSourceFromSettings,
  mapCoinGeckoTradeToSwap,
  preScreenCandidatesWithCoinGecko,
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

  it('filters dust holdings and keeps liquid/valuable SPL tokens in balance summary', () => {
    const summary = summarizeCoinGeckoBalances({
      walletAddress: W1,
      totalValueUsd: 1700,
      totalHoldings: 3,
      lastUpdatedAt: '2026-12-11T23:55:00Z',
      balances: [
        { network: 'solana', address: '11111111111111111111111111111111', tokenType: 'native', name: 'Solana', symbol: 'SOL', decimals: 9, coingeckoCoinId: 'solana', balanceRaw: '1000000000', balance: 10, priceUsd: 100, valueUsd: 1000, h24PriceChangePct: 2, totalReserveUsd: 1e9 },
        { network: 'solana', address: T1, tokenType: 'spl', name: 'PerpUp', symbol: 'PERPUP', decimals: 6, coingeckoCoinId: null, balanceRaw: '500', balance: 500, priceUsd: 1.4, valueUsd: 700, h24PriceChangePct: 12, totalReserveUsd: 25000 },
        { network: 'solana', address: 'DustMint11111111111111111111111111111111111', tokenType: 'spl', name: 'Spam', symbol: 'SPAM', decimals: 6, coingeckoCoinId: null, balanceRaw: '1', balance: 1, priceUsd: 0.0001, valueUsd: 0.0001, h24PriceChangePct: 0, totalReserveUsd: 1 },
      ],
    }, now);

    expect(summary.solBalance).toBe(10);
    expect(summary.holdings).toHaveLength(1);
    expect(summary.holdings[0]).toMatchObject({ mint: T1, symbol: 'PERPUP', valueUsd: 700 });
  });
});
