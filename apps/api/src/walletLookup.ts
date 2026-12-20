import type { WalletBalancesSnapshot, WalletPnlSnapshot, WalletTradesPage } from '@narra/market-data';

export type WalletArchetype =
  | 'MEV_ARB_BOT'
  | 'SMART_WHALE'
  | 'ALPHA_TRADER'
  | 'INSTITUTIONAL_VAULT'
  | 'ACTIVE_DEX_TRADER'
  | 'SOLANA_HOLDER'
  | 'FRESH_WALLET';

export interface InstantWalletHolding {
  mint: string;
  symbol: string;
  name: string;
  tokenType: string;
  balance: number;
  priceUsd: number | null;
  valueUsd: number;
  change24hPct: number | null;
  liquidityUsd: number | null;
  imageUrl: string | null;
}

export interface InstantWalletPnlToken {
  mint: string;
  symbol: string;
  name: string;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number | null;
  totalBuys: number;
  totalSells: number;
  totalBuyUsd: number | null;
  totalSellUsd: number | null;
  imageUrl: string | null;
}

export interface InstantWalletTrade {
  txHash: string;
  poolAddress: string | null;
  dexName: string;
  kind: 'buy' | 'sell';
  fromTokenAddress: string;
  toTokenAddress: string;
  fromAmount: number;
  toAmount: number;
  volumeUsd: number | null;
  at: string;
}

export interface InstantWalletProfile {
  address: string;
  smartScore: number;
  archetype: WalletArchetype;
  totalValueUsd: number;
  totalHoldings: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  totalTokensTraded: number;
  winRatePct: number | null;
  holdings: InstantWalletHolding[];
  topPnlTokens: InstantWalletPnlToken[];
  recentTrades: InstantWalletTrade[];
  generatedAt: string;
}

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 100;
const cache = new Map<string, { expiresAt: number; profile: InstantWalletProfile }>();

export function getCachedWalletProfile(address: string, now = Date.now()): InstantWalletProfile | null {
  const entry = cache.get(address);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(address);
    return null;
  }
  return entry.profile;
}

export function setCachedWalletProfile(address: string, profile: InstantWalletProfile, now = Date.now()): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(address, { expiresAt: now + CACHE_TTL_MS, profile });
}

export function clearWalletLookupCache(): void {
  cache.clear();
}

function formatDex(raw: string | null | undefined): string {
  if (!raw) return 'Solana DEX';
  return raw.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Pure scoring & normalization adapted from coingecko-seeker's instant wallet profiler.
 * Handles missing upstream sections gracefully without inventing zeroes for unavailable win rate.
 */
export function buildInstantWalletProfile(
  address: string,
  balances: WalletBalancesSnapshot | null,
  pnl: WalletPnlSnapshot | null,
  trades: WalletTradesPage | null,
  now = new Date(),
  imageByMint?: Map<string, string | null>,
): InstantWalletProfile {
  const holdings: InstantWalletHolding[] = (balances?.balances ?? [])
    .filter((b) => (b.valueUsd ?? 0) >= 0.01)
    .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
    .slice(0, 15)
    .map((b) => ({
      mint: b.address,
      symbol: b.symbol || 'SPL',
      name: b.name || b.symbol || 'Solana Token',
      tokenType: b.tokenType || 'spl',
      balance: b.balance,
      priceUsd: b.priceUsd,
      valueUsd: b.valueUsd ?? 0,
      change24hPct: b.h24PriceChangePct,
      liquidityUsd: b.totalReserveUsd,
      imageUrl: imageByMint?.get(b.address) ?? null,
    }));

  const allStats = pnl?.tokenStats ?? [];
  const topPnlTokens: InstantWalletPnlToken[] = allStats
    .filter((s) => Math.abs(s.realizedPnlUsd ?? 0) >= 1)
    .sort((a, b) => Math.abs(b.realizedPnlUsd ?? 0) - Math.abs(a.realizedPnlUsd ?? 0))
    .slice(0, 10)
    .map((s) => ({
      mint: s.address,
      symbol: s.symbol || 'SPL',
      name: s.name || s.symbol || 'Solana Token',
      realizedPnlUsd: s.realizedPnlUsd ?? 0,
      unrealizedPnlUsd: s.unrealizedPnlUsd,
      totalBuys: s.totalBuyCount,
      totalSells: s.totalSellCount,
      totalBuyUsd: s.totalBuyUsd,
      totalSellUsd: s.totalSellUsd,
      imageUrl: imageByMint?.get(s.address) ?? null,
    }));

  const recentTrades: InstantWalletTrade[] = (trades?.trades ?? []).slice(0, 15).map((t) => ({
    txHash: t.txHash,
    poolAddress: t.poolAddress,
    dexName: formatDex(t.poolDex),
    kind: t.kind,
    fromTokenAddress: t.fromTokenAddress,
    toTokenAddress: t.toTokenAddress,
    fromAmount: t.fromTokenAmount,
    toAmount: t.toTokenAmount,
    volumeUsd: t.volumeUsd,
    at: t.at,
  }));

  const totalValueUsd = balances?.totalValueUsd ?? 0;
  const totalHoldings = balances?.totalHoldings ?? holdings.length;
  const realizedPnlUsd = pnl?.totalRealizedPnlUsd ?? 0;
  const unrealizedPnlUsd = pnl?.totalUnrealizedPnlUsd ?? 0;
  const totalTokensTraded = pnl?.totalTokens ?? 0;

  const winners = allStats.filter((s) => (s.realizedPnlUsd ?? 0) > 0).length;
  const winRatePct = allStats.length > 0 ? Math.round((winners / allStats.length) * 1000) / 10 : null;

  let smartScore = 50;
  if (realizedPnlUsd >= 100_000) smartScore += 28;
  else if (realizedPnlUsd >= 10_000) smartScore += 18;
  else if (realizedPnlUsd > 0) smartScore += 8;
  else if (realizedPnlUsd < -10_000) smartScore -= 15;

  if (totalValueUsd >= 1_000_000) smartScore += 16;
  else if (totalValueUsd >= 50_000) smartScore += 10;
  else if (totalValueUsd >= 5_000) smartScore += 5;

  if (winRatePct !== null) {
    if (winRatePct >= 60) smartScore += 10;
    else if (winRatePct < 35) smartScore -= 10;
  }

  smartScore = Math.max(10, Math.min(99, Math.round(smartScore)));

  const isLikelyMevBot = totalTokensTraded >= 5_000 || realizedPnlUsd > 50_000_000;
  const archetype: WalletArchetype = isLikelyMevBot
    ? 'MEV_ARB_BOT'
    : realizedPnlUsd >= 50_000 && totalValueUsd >= 100_000
      ? 'SMART_WHALE'
      : realizedPnlUsd >= 10_000
        ? 'ALPHA_TRADER'
        : totalValueUsd >= 1_000_000
          ? 'INSTITUTIONAL_VAULT'
          : recentTrades.length >= 10
            ? 'ACTIVE_DEX_TRADER'
            : totalHoldings > 0
              ? 'SOLANA_HOLDER'
              : 'FRESH_WALLET';

  return {
    address,
    smartScore,
    archetype,
    totalValueUsd,
    totalHoldings,
    realizedPnlUsd,
    unrealizedPnlUsd,
    totalTokensTraded,
    winRatePct,
    holdings,
    topPnlTokens,
    recentTrades,
    generatedAt: now.toISOString(),
  };
}
