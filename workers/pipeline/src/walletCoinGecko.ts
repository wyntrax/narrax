import type { Prisma, PrismaClient } from '@narra/database';
import {
  CoinGeckoWalletSource,
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
  type WalletBalancesSnapshot,
  type WalletOnchainSource,
  type WalletOnchainTrade,
  type WalletPnlSnapshot,
} from '@narra/market-data';
import { SwapEventSchema, type SwapEvent } from '@narra/queue';
import { sanitizeUntrusted } from '@narra/shared';
import { KNOWN_SERVICE_FUNDERS } from '@narra/smart-money';
import { coingeckoConfigFromSettings } from './integrationSettings';
import { makeWalletEventStore } from './prismaStores';
import { DISCOVERY_EXCLUDED_ADDRESSES } from './tokenWalletDiscovery';

export const CG_PNL_PREFIX = 'wallet.cg.pnl.';
export const CG_TRADES_PREFIX = 'wallet.cg.trades.';
export const CG_TRANSFERS_PREFIX = 'wallet.cg.transfers.';
export const CG_BALANCES_PREFIX = 'wallet.cg.balances.';
export const CG_TRENDING_WHALES_KEY = 'wallet.discovery.trendingWhales';
export const CG_TRENDING_DISCOVERY_LAST_KEY = 'wallet.cg.trendingDiscovery.lastAt';

export const CG_TRENDING_WHALE_BUDGETS = {
  cooldownMs: 30 * 60_000,
  maxPools: 3,
  minTradeUsd: 500,
  maxPnlChecks: 6,
  maxTokensLimit: 2_500,
  minRealizedPnlUsd: 1_000,
  maxRealizedPnlUsd: 5_000_000,
  maxStoredWhales: 8,
} as const;

export interface TrendingWhaleItem {
  address: string;
  poolSymbol: string;
  pairName: string;
  dexName: string;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  winRatePct: number | null;
  totalTokens: number;
  lastTradeUsd: number;
}

/** Strict per-cycle Analyst-plan budgets to keep background credit usage minimal (~11 credits / 15m max). */
export const CG_WALLET_BUDGETS = {
  pnlMaxPerCycle: 3,
  pnlCacheTtlMs: 24 * 3_600_000,
  tradesMaxWalletsPerCycle: 2,
  tradesMaxPagesPerWallet: 2,
  tradesCooldownMs: 6 * 3_600_000,
  transfersMaxWalletsPerCycle: 2,
  transfersMaxPagesPerWallet: 1,
  transfersTtlMs: 12 * 3_600_000,
  balancesMaxWalletsPerCycle: 2,
  balancesTtlMs: 6 * 3_600_000,
  minBalanceDisplayUsd: 0.01,
  minBalanceReserveUsd: 100,
  maxStoredHoldings: 30,
  maxStoredInboundMints: 50,
} as const;

const NATIVE_SOL_ADDRESS = '11111111111111111111111111111111';
const STABLE_MINTS = new Set([USDC_MINT, USDT_MINT]);
const QUOTE_MINTS = new Set([WSOL_MINT, USDC_MINT, USDT_MINT, NATIVE_SOL_ADDRESS]);
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface CoinGeckoPnlSummary {
  version: 1;
  checkedAt: string;
  totalRealizedPnlUsd: number | null;
  totalUnrealizedPnlUsd: number | null;
  totalTokens: number;
  organicTokens: number;
  profitableOrganicTokens: number;
  organicRealizedPnlUsd: number;
  verdict: 'PASS' | 'NEUTRAL' | 'WEAK';
}

export interface CoinGeckoHoldingItem {
  mint: string;
  symbol: string | null;
  name: string | null;
  balance: number;
  priceUsd: number | null;
  valueUsd: number | null;
  h24PriceChangePct: number | null;
  totalReserveUsd: number | null;
}

export interface CoinGeckoBalancesSummary {
  version: 1;
  checkedAt: string;
  lastUpdatedAt: string | null;
  totalValueUsd: number | null;
  totalHoldings: number;
  solBalance: number | null;
  concentratedHoldings?: number;
  holdings: CoinGeckoHoldingItem[];
}

export interface CoinGeckoTransfersSummary {
  version: 1;
  checkedAt: string;
  inboundMints: string[];
  linkedWallets: number;
}

let cachedWalletClient: { key: string; source: CoinGeckoWalletSource } | null = null;

/**
 * Returns a CoinGecko Analyst/Pro wallet client ONLY when CoinGecko Analyst is explicitly enabled
 * and configured with a Pro API URL/key. Returns null otherwise (no requests, no errors).
 */
export async function coingeckoWalletSourceFromSettings(
  db: Pick<PrismaClient, 'systemSetting'>,
  env: Record<string, string | undefined> = process.env,
): Promise<CoinGeckoWalletSource | null> {
  const cfg = await coingeckoConfigFromSettings(db, env).catch(() => null);
  if (!cfg || /geckoterminal\.com/i.test(cfg.baseUrl)) return null;
  const key = `${cfg.apiKey}|${cfg.baseUrl}|${cfg.minIntervalMs}`;
  if (cachedWalletClient?.key !== key) {
    cachedWalletClient = {
      key,
      source: new CoinGeckoWalletSource({
        apiKey: cfg.apiKey,
        baseUrl: cfg.baseUrl,
        minIntervalMs: cfg.minIntervalMs,
      }),
    };
  }
  return cachedWalletClient.source;
}

function isFreshIso(iso: unknown, now: Date, ttlMs: number): boolean {
  if (typeof iso !== 'string') return false;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && ts <= +now && +now - ts <= ttlMs;
}

/**
 * Filters out zero-cost airdrop/honeypot anomalies where `totalBuyCount === 0` or `totalBuyUsd < $1`
 * so candidate pre-screening reflects genuine organic trading results.
 */
export function summarizeCoinGeckoPnl(pnl: WalletPnlSnapshot, now: Date): CoinGeckoPnlSummary {
  let organicTokens = 0;
  let profitableOrganicTokens = 0;
  let organicRealizedPnlUsd = 0;
  for (const t of pnl.tokenStats) {
    if (t.totalBuyCount >= 1 && (t.totalBuyUsd ?? 0) >= 1) {
      organicTokens++;
      const r = t.realizedPnlUsd ?? 0;
      if (Number.isFinite(r)) {
        organicRealizedPnlUsd += r;
        if (r > 0) profitableOrganicTokens++;
      }
    }
  }
  organicRealizedPnlUsd = Math.round(organicRealizedPnlUsd * 100) / 100;
  let verdict: CoinGeckoPnlSummary['verdict'] = 'NEUTRAL';
  if (
    organicTokens >= 3 &&
    profitableOrganicTokens >= 2 &&
    profitableOrganicTokens / organicTokens >= 0.35 &&
    organicRealizedPnlUsd >= 50
  ) {
    verdict = 'PASS';
  } else if (
    (organicTokens >= 3 && organicRealizedPnlUsd <= -50) ||
    (pnl.totalTokens >= 5 && (pnl.totalRealizedPnlUsd ?? 0) <= -100) ||
    (organicTokens >= 10 && organicRealizedPnlUsd <= 5)
  ) {
    verdict = 'WEAK';
  }
  return {
    version: 1,
    checkedAt: now.toISOString(),
    totalRealizedPnlUsd: pnl.totalRealizedPnlUsd,
    totalUnrealizedPnlUsd: pnl.totalUnrealizedPnlUsd,
    totalTokens: pnl.totalTokens,
    organicTokens,
    profitableOrganicTokens,
    organicRealizedPnlUsd,
    verdict,
  };
}

export function summarizeCoinGeckoBalances(snap: WalletBalancesSnapshot, now: Date): CoinGeckoBalancesSummary {
  let solBalance: number | null = null;
  let concentratedHoldings = 0;
  const holdings: CoinGeckoHoldingItem[] = [];
  for (const b of snap.balances) {
    if (b.tokenType === 'native' || b.address === NATIVE_SOL_ADDRESS) {
      solBalance = (solBalance ?? 0) + b.balance;
      continue;
    }
    if (!BASE58_ADDRESS.test(b.address) || b.balance <= 0) continue;
    const val = b.valueUsd ?? 0;
    const res = b.totalReserveUsd ?? 0;
    if (val < CG_WALLET_BUDGETS.minBalanceDisplayUsd && res < CG_WALLET_BUDGETS.minBalanceReserveUsd) continue;
    if (
      b.valueUsd != null &&
      b.valueUsd >= 1000 &&
      b.totalReserveUsd != null &&
      b.totalReserveUsd > 0 &&
      b.valueUsd >= b.totalReserveUsd * 0.5
    ) {
      concentratedHoldings++;
    }
    holdings.push({
      mint: b.address,
      symbol: b.symbol ? sanitizeUntrusted(b.symbol, 24) || null : null,
      name: b.name ? sanitizeUntrusted(b.name, 60) || null : null,
      balance: b.balance,
      priceUsd: b.priceUsd,
      valueUsd: b.valueUsd,
      h24PriceChangePct: b.h24PriceChangePct,
      totalReserveUsd: b.totalReserveUsd,
    });
  }
  holdings.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1) || b.balance - a.balance);
  return {
    version: 1,
    checkedAt: now.toISOString(),
    lastUpdatedAt: snap.lastUpdatedAt,
    totalValueUsd: snap.totalValueUsd,
    totalHoldings: snap.totalHoldings,
    solBalance,
    concentratedHoldings,
    holdings: holdings.slice(0, CG_WALLET_BUDGETS.maxStoredHoldings),
  };
}

/**
 * Bounded 1-credit candidate pre-screening via `/pnl`. Cached 24h in `SystemSetting`.
 * Never blocks intake on provider failures; returns cached + newly fetched summaries.
 */
export async function preScreenCandidatesWithCoinGecko(
  db: Pick<PrismaClient, 'systemSetting'>,
  source: Pick<WalletOnchainSource, 'getWalletPnl'> | null,
  addresses: readonly string[],
  now = new Date(),
  maxCalls: number = CG_WALLET_BUDGETS.pnlMaxPerCycle,
): Promise<{ summaries: Map<string, CoinGeckoPnlSummary>; fetched: number; failures: number }> {
  const unique = [...new Set(addresses.filter((a) => BASE58_ADDRESS.test(a)))];
  const summaries = new Map<string, CoinGeckoPnlSummary>();
  if (!unique.length || typeof db.systemSetting?.findMany !== 'function') {
    return { summaries, fetched: 0, failures: 0 };
  }
  const rows = await db.systemSetting.findMany({
    where: { key: { in: unique.map((a) => `${CG_PNL_PREFIX}${a}`) } },
    select: { key: true, value: true },
  });
  for (const row of rows) {
    const addr = row.key.slice(CG_PNL_PREFIX.length);
    const val = row.value as Partial<CoinGeckoPnlSummary> | null;
    if (val && val.version === 1 && isFreshIso(val.checkedAt, now, CG_WALLET_BUDGETS.pnlCacheTtlMs) && typeof val.verdict === 'string') {
      summaries.set(addr, val as CoinGeckoPnlSummary);
    }
  }
  if (!source || maxCalls <= 0) return { summaries, fetched: 0, failures: 0 };

  let fetched = 0;
  let failures = 0;
  for (const addr of unique) {
    if (summaries.has(addr)) continue;
    if (fetched + failures >= maxCalls) break;
    try {
      const pnl = await source.getWalletPnl(addr);
      if (!pnl) continue;
      const summary = summarizeCoinGeckoPnl(pnl, now);
      await db.systemSetting.upsert({
        where: { key: `${CG_PNL_PREFIX}${addr}` },
        create: { key: `${CG_PNL_PREFIX}${addr}`, value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
        update: { value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
      });
      summaries.set(addr, summary);
      fetched++;
    } catch {
      failures++;
    }
  }
  return { summaries, fetched, failures };
}

/**
 * Maps a CoinGecko Solana DEX trade to NarraX's `SwapEvent`.
 * Supports WSOL-quoted swaps directly and USDC/USDT-quoted swaps when contemporaneous `solUsd` is known.
 * Skips anomalous trades, mismatched senders, and non-quoted token-to-token hops.
 */
export function mapCoinGeckoTradeToSwap(
  trade: WalletOnchainTrade,
  walletAddress: string,
  solUsd: number | null,
  bounds?: { sinceMs?: number; untilMs?: number },
): SwapEvent | null {
  if (trade.isAnomalous || trade.txFromAddress !== walletAddress) return null;
  const atMs = Date.parse(trade.at);
  if (!Number.isFinite(atMs)) return null;
  if (bounds?.sinceMs !== undefined && atMs < bounds.sinceMs) return null;
  if (bounds?.untilMs !== undefined && atMs > bounds.untilMs) return null;

  const { fromTokenAddress: fromMint, toTokenAddress: toMint, fromTokenAmount: fromAmt, toTokenAmount: toAmt } = trade;
  let side: 'BUY' | 'SELL' | null = null;
  let mint = '';
  let amountSol = 0;
  let tokenAmount = 0;

  if (fromMint === WSOL_MINT && !QUOTE_MINTS.has(toMint)) {
    side = 'BUY';
    mint = toMint;
    amountSol = fromAmt;
    tokenAmount = toAmt;
  } else if (toMint === WSOL_MINT && !QUOTE_MINTS.has(fromMint)) {
    side = 'SELL';
    mint = fromMint;
    amountSol = toAmt;
    tokenAmount = fromAmt;
  } else if (solUsd !== null && Number.isFinite(solUsd) && solUsd > 0 && trade.volumeUsd !== null && trade.volumeUsd >= 1) {
    if (STABLE_MINTS.has(fromMint) && !QUOTE_MINTS.has(toMint)) {
      side = 'BUY';
      mint = toMint;
      amountSol = trade.volumeUsd / solUsd;
      tokenAmount = toAmt;
    } else if (STABLE_MINTS.has(toMint) && !QUOTE_MINTS.has(fromMint)) {
      side = 'SELL';
      mint = fromMint;
      amountSol = trade.volumeUsd / solUsd;
      tokenAmount = fromAmt;
    }
  }

  if (!side || !BASE58_ADDRESS.test(mint) || !Number.isFinite(amountSol) || amountSol <= 0 || !Number.isFinite(tokenAmount) || tokenAmount <= 0) {
    return null;
  }
  const parsed = SwapEventSchema.safeParse({
    signature: trade.txHash,
    wallet: walletAddress,
    mint,
    side,
    amountSol,
    tokenAmount,
    at: trade.at,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Bounded CoinGecko `/trades` backfill for active tracked wallets.
 * Captures USDC/USDT-quoted swaps missed by SOL-only Helius parsing and relieves Helius-capped wallets.
 */
export async function refreshCoinGeckoWalletTrades(
  db: PrismaClient,
  source: Pick<WalletOnchainSource, 'getWalletTrades'> | null,
  now = new Date(),
  opts: { maxWallets?: number; maxPages?: number } = {},
) {
  const out = { scannedWallets: 0, pagesRead: 0, createdTrades: 0, failures: 0 };
  if (!source) return out;
  const maxWallets = Math.max(1, opts.maxWallets ?? CG_WALLET_BUDGETS.tradesMaxWalletsPerCycle);
  const maxPages = Math.max(1, opts.maxPages ?? CG_WALLET_BUDGETS.tradesMaxPagesPerWallet);
  const cooldownCutoff = new Date(+now - CG_WALLET_BUDGETS.tradesCooldownMs);

  const candidates = await db.$queryRaw<{ id: string; address: string }[]>`
    SELECT w.id, w.address
    FROM "TrackedWallet" w
    LEFT JOIN "SystemSetting" c ON c.key = ${CG_TRADES_PREFIX} || w.id
    LEFT JOIN "SystemSetting" h ON h.key = 'wallet.history.' || w.id
    LEFT JOIN "SystemSetting" i ON i.key = 'wallet.intelligence.' || w.id
    WHERE w.active = true
      AND w."researchReview" <> 'REJECTED'
      AND COALESCE((i.value->'automation'->>'automated')::boolean, false) = false
      AND (c.key IS NULL OR c."updatedAt" <= ${cooldownCutoff})
    ORDER BY
      CASE WHEN w."researchReview" = 'APPROVED' THEN 0 ELSE 1 END ASC,
      CASE WHEN h.key IS NULL OR h.value->>'capped' IS DISTINCT FROM 'false' THEN 0 ELSE 1 END ASC,
      COALESCE(c."updatedAt", w."createdAt") ASC,
      w.id ASC
    LIMIT ${maxWallets}
  `;
  if (!candidates.length) return out;

  const solRow = await db.systemSetting.findUnique({ where: { key: 'market.solUsd' } });
  const solVal = solRow?.value as { priceUsd?: unknown } | null | undefined;
  const solUsd = typeof solVal?.priceUsd === 'number' && Number.isFinite(solVal.priceUsd) && solVal.priceUsd > 0 ? solVal.priceUsd : null;
  const sinceMs = +now - 30 * 86_400_000;
  const untilMs = +now;
  const store = makeWalletEventStore(db);

  for (const wallet of candidates) {
    try {
      let cursor: string | undefined;
      let pages = 0;
      let tradesRead = 0;
      let walletCreated = 0;
      while (pages < maxPages) {
        const page = await source.getWalletTrades(wallet.address, cursor);
        pages++;
        out.pagesRead++;
        tradesRead += page.trades.length;
        let hitWindowEnd = false;
        for (const t of page.trades) {
          const ts = Date.parse(t.at);
          if (Number.isFinite(ts) && ts < sinceMs) {
            hitWindowEnd = true;
            continue;
          }
          const swap = mapCoinGeckoTradeToSwap(t, wallet.address, solUsd, { sinceMs, untilMs });
          if (swap && (await store.saveWalletTrade(swap)) === 'created') {
            walletCreated++;
            out.createdTrades++;
          }
        }
        if (!page.nextCursor || hitWindowEnd || page.trades.length === 0) break;
        cursor = page.nextCursor;
      }
      const checkpoint = { version: 1, checkedAt: now.toISOString(), pagesRead: pages, tradesRead, createdTrades: walletCreated };
      await db.systemSetting.upsert({
        where: { key: `${CG_TRADES_PREFIX}${wallet.id}` },
        create: { key: `${CG_TRADES_PREFIX}${wallet.id}`, value: checkpoint, updatedAt: now },
        update: { value: checkpoint, updatedAt: now },
      });
      out.scannedWallets++;
    } catch {
      out.failures++;
    }
  }
  return out;
}

/**
 * Bounded CoinGecko `/transfers` inspection for active non-automated wallets.
 * Records recent non-swap inbound token mints and `TRANSFER` relationships between tracked wallets,
 * then rebuilds `'transfer'` clusters for wallets not already in a `'funding'` cluster.
 */
export async function refreshCoinGeckoTransfers(
  db: PrismaClient,
  source: Pick<WalletOnchainSource, 'getWalletTransfers'> | null,
  now = new Date(),
  opts: { maxWallets?: number } = {},
) {
  const out = { scannedWallets: 0, inboundMintsRecorded: 0, relationshipsCreated: 0, clusters: 0, failures: 0 };
  if (!source) return out;
  const maxWallets = Math.max(1, opts.maxWallets ?? CG_WALLET_BUDGETS.transfersMaxWalletsPerCycle);
  const cutoff = new Date(+now - CG_WALLET_BUDGETS.transfersTtlMs);

  const due = await db.$queryRaw<{ id: string; address: string }[]>`
    SELECT w.id, w.address
    FROM "TrackedWallet" w
    LEFT JOIN "SystemSetting" t ON t.key = ${CG_TRANSFERS_PREFIX} || w.id
    LEFT JOIN "SystemSetting" i ON i.key = 'wallet.intelligence.' || w.id
    LEFT JOIN "WalletProfile" p ON p."walletId" = w.id
    WHERE w.active = true
      AND w."researchReview" <> 'REJECTED'
      AND COALESCE((i.value->'automation'->>'automated')::boolean, false) = false
      AND (t.key IS NULL OR t."updatedAt" <= ${cutoff})
    ORDER BY
      CASE WHEN w."researchReview" = 'APPROVED' THEN 0 WHEN p.id IS NOT NULL THEN 1 ELSE 2 END ASC,
      COALESCE(t."updatedAt", w."createdAt") ASC,
      w.id ASC
    LIMIT ${maxWallets}
  `;
  if (!due.length) return out;

  const activeWallets = await db.trackedWallet.findMany({
    where: { active: true },
    select: { id: true, address: true },
  });
  const addressToId = new Map(activeWallets.map((w) => [w.address, w.id]));
  const sevenDaysAgo = +now - 7 * 86_400_000;

  for (const wallet of due) {
    try {
      const [page, recentTrades] = await Promise.all([
        source.getWalletTransfers(wallet.address),
        db.walletTrade.findMany({
          where: { walletId: wallet.id, at: { gte: new Date(+now - 14 * 86_400_000) } },
          select: { signature: true },
          take: 1000,
        }),
      ]);
      const swapTxs = new Set(recentTrades.map((t) => t.signature));
      const inboundMints = new Set<string>();
      const peerCounts = new Map<string, { count: number; quoteTransfer: boolean; lastMint: string }>();

      for (const tr of page.transfers) {
        if (swapTxs.has(tr.txHash)) continue;
        const ts = Date.parse(tr.at);
        if (tr.direction === 'in' && Number.isFinite(ts) && ts >= sevenDaysAgo && !QUOTE_MINTS.has(tr.tokenAddress) && BASE58_ADDRESS.test(tr.tokenAddress)) {
          inboundMints.add(tr.tokenAddress);
        }
        if ((tr.tokenAddress === NATIVE_SOL_ADDRESS || tr.tokenAddress === WSOL_MINT) && tr.amount < 0.001) continue;
        const peerAddr = tr.direction === 'in' ? tr.fromAddress : tr.toAddress;
        if (
          !peerAddr ||
          peerAddr === wallet.address ||
          DISCOVERY_EXCLUDED_ADDRESSES.has(peerAddr) ||
          KNOWN_SERVICE_FUNDERS.has(peerAddr)
        ) continue;
        const peerId = addressToId.get(peerAddr);
        if (!peerId || peerId === wallet.id) continue;
        const prev = peerCounts.get(peerId) ?? { count: 0, quoteTransfer: false, lastMint: tr.tokenAddress };
        prev.count++;
        if (QUOTE_MINTS.has(tr.tokenAddress)) prev.quoteTransfer = true;
        prev.lastMint = tr.tokenAddress;
        peerCounts.set(peerId, prev);
      }

      for (const [peerId, info] of peerCounts) {
        const [fromId, toId] = wallet.id < peerId ? [wallet.id, peerId] : [peerId, wallet.id];
        const confidence = info.count >= 2 || info.quoteTransfer ? 'HIGH' : 'MEDIUM';
        await db.walletRelationship.upsert({
          where: { fromId_toId_kind: { fromId, toId, kind: 'TRANSFER' } },
          create: { fromId, toId, kind: 'TRANSFER', confidence, evidence: { count: info.count, quoteTransfer: info.quoteTransfer, lastMint: info.lastMint } },
          update: { confidence, evidence: { count: info.count, quoteTransfer: info.quoteTransfer, lastMint: info.lastMint } },
        });
        out.relationshipsCreated++;
      }

      const mintsList = [...inboundMints].slice(0, CG_WALLET_BUDGETS.maxStoredInboundMints);
      const summary: CoinGeckoTransfersSummary = {
        version: 1,
        checkedAt: now.toISOString(),
        inboundMints: mintsList,
        linkedWallets: peerCounts.size,
      };
      await db.systemSetting.upsert({
        where: { key: `${CG_TRANSFERS_PREFIX}${wallet.id}` },
        create: { key: `${CG_TRANSFERS_PREFIX}${wallet.id}`, value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
        update: { value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
      });
      out.inboundMintsRecorded += mintsList.length;
      out.scannedWallets++;
    } catch {
      out.failures++;
    }
  }

  if (out.relationshipsCreated > 0) {
    out.clusters = await rebuildTransferClusters(db);
  }
  return out;
}

/**
 * Rebuilds `'transfer'` clusters from `WalletRelationship(kind='TRANSFER')` without touching `'funding'` clusters.
 * Timing clusters are lower priority and will not override `'transfer'` clusters during `recomputeWalletIntelligence`.
 */
export async function rebuildTransferClusters(db: PrismaClient): Promise<number> {
  const [edges, eligibleWallets] = await Promise.all([
    db.walletRelationship.findMany({ where: { kind: 'TRANSFER' }, select: { fromId: true, toId: true, confidence: true } }),
    db.trackedWallet.findMany({
      where: { active: true, OR: [{ clusterId: null }, { cluster: { label: { in: ['timing', 'transfer'] } } }] },
      select: { id: true },
    }),
  ]);
  const eligible = new Set(eligibleWallets.map((w) => w.id));
  const parent = new Map<string, string>();
  const find = (x: string): string => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  for (const e of edges) {
    if (!eligible.has(e.fromId) || !eligible.has(e.toId)) continue;
    parent.set(find(e.fromId), find(e.toId));
  }
  const groups = new Map<string, { ids: Set<string>; conf: 'HIGH' | 'MEDIUM' | 'LOW' }>();
  const rank = { LOW: 0, MEDIUM: 1, HIGH: 2 } as const;
  for (const e of edges) {
    if (!eligible.has(e.fromId) || !eligible.has(e.toId)) continue;
    const root = find(e.fromId);
    const g = groups.get(root) ?? { ids: new Set<string>(), conf: 'HIGH' as const };
    g.ids.add(e.fromId);
    g.ids.add(e.toId);
    if (rank[e.confidence] < rank[g.conf]) g.conf = e.confidence;
    groups.set(root, g);
  }
  const clusters = [...groups.values()].filter((g) => g.ids.size >= 2);
  await db.$transaction([
    db.trackedWallet.updateMany({ where: { cluster: { label: 'transfer' } }, data: { clusterId: null } }),
    db.walletCluster.deleteMany({ where: { label: 'transfer' } }),
    ...clusters.map((c) => db.walletCluster.create({
      data: { label: 'transfer', confidence: c.conf, wallets: { connect: [...c.ids].sort().map((id) => ({ id })) } },
    })),
  ]);
  return clusters.length;
}

/**
 * Bounded CoinGecko `/balances` verification for `APPROVED` and scored wallets so Wallet Detail
 * can display verified live on-chain SPL holdings alongside 30-day swap-inferred open positions.
 */
export async function refreshCoinGeckoBalances(
  db: PrismaClient,
  source: Pick<WalletOnchainSource, 'getWalletBalances'> | null,
  now = new Date(),
  opts: { maxWallets?: number } = {},
) {
  const out = { scannedWallets: 0, failures: 0 };
  if (!source) return out;
  const maxWallets = Math.max(1, opts.maxWallets ?? CG_WALLET_BUDGETS.balancesMaxWalletsPerCycle);
  const cutoff = new Date(+now - CG_WALLET_BUDGETS.balancesTtlMs);

  const due = await db.$queryRaw<{ id: string; address: string }[]>`
    SELECT w.id, w.address
    FROM "TrackedWallet" w
    LEFT JOIN "SystemSetting" b ON b.key = ${CG_BALANCES_PREFIX} || w.id
    LEFT JOIN "SystemSetting" i ON i.key = 'wallet.intelligence.' || w.id
    LEFT JOIN "WalletProfile" p ON p."walletId" = w.id
    WHERE w.active = true
      AND w."researchReview" <> 'REJECTED'
      AND COALESCE((i.value->'automation'->>'automated')::boolean, false) = false
      AND (w."researchReview" = 'APPROVED' OR p.score >= 55)
      AND (b.key IS NULL OR b."updatedAt" <= ${cutoff})
    ORDER BY
      CASE WHEN w."researchReview" = 'APPROVED' THEN 0 ELSE 1 END ASC,
      COALESCE(p.score, 0) DESC,
      COALESCE(b."updatedAt", w."createdAt") ASC,
      w.id ASC
    LIMIT ${maxWallets}
  `;
  for (const wallet of due) {
    try {
      const snap = await source.getWalletBalances(wallet.address);
      if (!snap) continue;
      const summary = summarizeCoinGeckoBalances(snap, now);
      await db.systemSetting.upsert({
        where: { key: `${CG_BALANCES_PREFIX}${wallet.id}` },
        create: { key: `${CG_BALANCES_PREFIX}${wallet.id}`, value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
        update: { value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
      });
      out.scannedWallets++;
    } catch {
      out.failures++;
    }
  }
  return out;
}

/**
 * Discovers profitable whale wallets trading top trending Solana pools via CoinGecko Analyst
 * (zero Helius RPC cost). Filters out MEV/arb bots and non-positive net PnL wallets, upserts
 * passing addresses as PENDING WalletCandidate rows (never overwriting reviewed rows), and
 * persists the latest snapshot for the Smart Money UI.
 */
export async function discoverTrendingWhaleCandidates(
  db: PrismaClient,
  source: Pick<WalletOnchainSource, 'getTrendingPools' | 'getPoolRecentTrades' | 'getWalletPnl'> | null,
  now = new Date(),
): Promise<{ skipped?: string; poolsScanned: number; checked: number; discovered: number; errors: number }> {
  const out: { skipped?: string; poolsScanned: number; checked: number; discovered: number; errors: number } = {
    poolsScanned: 0,
    checked: 0,
    discovered: 0,
    errors: 0,
  };
  if (!source?.getTrendingPools || !source?.getPoolRecentTrades) {
    out.skipped = 'SOURCE_UNAVAILABLE';
    return out;
  }

  const lastRow = await db.systemSetting.findUnique({ where: { key: CG_TRENDING_DISCOVERY_LAST_KEY } });
  const lastAt = (lastRow?.value as { at?: unknown } | null)?.at;
  if (isFreshIso(lastAt, now, CG_TRENDING_WHALE_BUDGETS.cooldownMs)) {
    out.skipped = 'COOLDOWN';
    return out;
  }

  const pools = await source.getTrendingPools(CG_TRENDING_WHALE_BUDGETS.maxPools).catch(() => {
    out.errors++;
    return [];
  });
  out.poolsScanned = pools.length;
  if (!pools.length) {
    await db.systemSetting.upsert({
      where: { key: CG_TRENDING_DISCOVERY_LAST_KEY },
      create: { key: CG_TRENDING_DISCOVERY_LAST_KEY, value: { at: now.toISOString() }, updatedAt: now },
      update: { value: { at: now.toISOString() }, updatedAt: now },
    });
    return out;
  }

  const candidateMap = new Map<string, { address: string; poolSymbol: string; pairName: string; dexName: string; lastTradeUsd: number }>();
  for (const pool of pools) {
    try {
      const trades = await source.getPoolRecentTrades(pool.poolAddress, CG_TRENDING_WHALE_BUDGETS.minTradeUsd);
      for (const tr of trades) {
        if (!BASE58_ADDRESS.test(tr.walletAddress) || DISCOVERY_EXCLUDED_ADDRESSES.has(tr.walletAddress)) continue;
        const prev = candidateMap.get(tr.walletAddress);
        if (!prev || tr.volumeUsd > prev.lastTradeUsd) {
          candidateMap.set(tr.walletAddress, {
            address: tr.walletAddress,
            poolSymbol: sanitizeUntrusted(pool.baseSymbol, 32) || 'TOKEN',
            pairName: sanitizeUntrusted(pool.pairName, 64) || 'TOKEN / SOL',
            dexName: sanitizeUntrusted(pool.dexName, 40) || 'Solana DEX',
            lastTradeUsd: tr.volumeUsd,
          });
        }
      }
    } catch {
      out.errors++;
    }
  }

  const rawAddresses = [...candidateMap.keys()];
  if (rawAddresses.length) {
    const [trackedRows, rejectedRows] = await Promise.all([
      typeof db.trackedWallet?.findMany === 'function'
        ? db.trackedWallet.findMany({ where: { address: { in: rawAddresses } }, select: { address: true } })
        : Promise.resolve([]),
      typeof db.walletCandidate?.findMany === 'function'
        ? db.walletCandidate.findMany({ where: { status: 'REJECTED', address: { in: rawAddresses } }, select: { address: true } })
        : Promise.resolve([]),
    ]);
    const excluded = new Set([...trackedRows.map((r) => r.address), ...rejectedRows.map((r) => r.address)]);
    const toCheck = rawAddresses.filter((a) => !excluded.has(a)).slice(0, CG_TRENDING_WHALE_BUDGETS.maxPnlChecks);

    const cachedRows = toCheck.length
      ? await db.systemSetting.findMany({ where: { key: { in: toCheck.map((a) => `${CG_PNL_PREFIX}${a}`) } } })
      : [];
    const cachedByAddr = new Map<string, CoinGeckoPnlSummary>();
    for (const row of cachedRows) {
      const addr = row.key.slice(CG_PNL_PREFIX.length);
      const val = row.value as Partial<CoinGeckoPnlSummary> | null;
      if (val && isFreshIso(val.checkedAt, now, CG_WALLET_BUDGETS.pnlCacheTtlMs)) {
        cachedByAddr.set(addr, val as CoinGeckoPnlSummary);
      }
    }

    const whales: TrendingWhaleItem[] = [];
    for (const addr of toCheck) {
      let summary = cachedByAddr.get(addr);
      if (!summary) {
        out.checked++;
        try {
          const pnl = await source.getWalletPnl(addr);
          if (!pnl) continue;
          summary = summarizeCoinGeckoPnl(pnl, now);
          await db.systemSetting.upsert({
            where: { key: `${CG_PNL_PREFIX}${addr}` },
            create: { key: `${CG_PNL_PREFIX}${addr}`, value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
            update: { value: summary as unknown as Prisma.InputJsonValue, updatedAt: now },
          });
        } catch {
          out.errors++;
          continue;
        }
      }

      const realized = summary.totalRealizedPnlUsd ?? 0;
      const unrealized = summary.totalUnrealizedPnlUsd ?? 0;
      const totalTokens = summary.totalTokens ?? 0;
      if (totalTokens > CG_TRENDING_WHALE_BUDGETS.maxTokensLimit) continue;
      if (realized < CG_TRENDING_WHALE_BUDGETS.minRealizedPnlUsd || realized > CG_TRENDING_WHALE_BUDGETS.maxRealizedPnlUsd) continue;
      if (realized + unrealized <= 0) continue;

      const meta = candidateMap.get(addr)!;
      const winRatePct = summary.organicTokens > 0
        ? Math.round((summary.profitableOrganicTokens / summary.organicTokens) * 1000) / 10
        : null;
      const score = Math.min(95, Math.max(40, Math.round(
        40 + (realized >= 100_000 ? 30 : realized >= 25_000 ? 22 : realized >= 5_000 ? 14 : 6) +
        (winRatePct != null ? Math.min(25, winRatePct * 0.25) : 5),
      )));

      whales.push({
        address: addr,
        poolSymbol: meta.poolSymbol,
        pairName: meta.pairName,
        dexName: meta.dexName,
        realizedPnlUsd: Math.round(realized * 100) / 100,
        unrealizedPnlUsd: Math.round(unrealized * 100) / 100,
        winRatePct,
        totalTokens,
        lastTradeUsd: meta.lastTradeUsd,
      });

      if (typeof db.walletCandidate?.findUnique === 'function' && typeof db.walletCandidate?.upsert === 'function') {
        const existing = await db.walletCandidate.findUnique({ where: { address: addr }, select: { status: true } });
        if (!existing || existing.status === 'PENDING') {
          const evidence = {
            source: 'coingecko_trending_whale',
            checkedAt: now.toISOString(),
            poolSymbol: meta.poolSymbol,
            pairName: meta.pairName,
            dexName: meta.dexName,
            realizedPnlUsd: Math.round(realized * 100) / 100,
            unrealizedPnlUsd: Math.round(unrealized * 100) / 100,
            winRatePct,
            totalTokens,
            lastTradeUsd: meta.lastTradeUsd,
          };
          await db.walletCandidate.upsert({
            where: { address: addr },
            create: {
              address: addr,
              score,
              winnerTokens: Math.max(2, summary.profitableOrganicTokens),
              status: 'PENDING',
              evidence: evidence as unknown as Prisma.InputJsonValue,
            },
            update: {
              score,
              winnerTokens: Math.max(2, summary.profitableOrganicTokens),
              evidence: evidence as unknown as Prisma.InputJsonValue,
            },
          });
        }
      }
      out.discovered++;
    }

    whales.sort((a, b) => b.realizedPnlUsd - a.realizedPnlUsd);
    await db.systemSetting.upsert({
      where: { key: CG_TRENDING_WHALES_KEY },
      create: {
        key: CG_TRENDING_WHALES_KEY,
        value: { checkedAt: now.toISOString(), items: whales.slice(0, CG_TRENDING_WHALE_BUDGETS.maxStoredWhales) } as unknown as Prisma.InputJsonValue,
        updatedAt: now,
      },
      update: {
        value: { checkedAt: now.toISOString(), items: whales.slice(0, CG_TRENDING_WHALE_BUDGETS.maxStoredWhales) } as unknown as Prisma.InputJsonValue,
        updatedAt: now,
      },
    });
  }

  await db.systemSetting.upsert({
    where: { key: CG_TRENDING_DISCOVERY_LAST_KEY },
    create: { key: CG_TRENDING_DISCOVERY_LAST_KEY, value: { at: now.toISOString() }, updatedAt: now },
    update: { value: { at: now.toISOString() }, updatedAt: now },
  });
  return out;
}
