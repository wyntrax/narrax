import type { PrismaClient } from '@narra/database';
import { sanitizeUntrusted } from '@narra/shared';

/**
 * Free (zero Treg / RPC cost) on-chain market breakout alert lane.
 * Catches tokens surging in volume + liquidity + holders + tracked-wallet interest
 * even when they do not match one of the static X narrative topics (e.g. viral launches like Rattle Client).
 * Research-only: emits `WATCH` alerts, never orders or trade instructions.
 */
export const MARKET_BREAKOUT_RULES = {
  minMarketCapUsd: 15_000,
  maxMarketCapUsd: 5_000_000,
  minLiquidityUsd: 20_000,
  minVolume24hUsd: 150_000,
  minTurnoverRatio: 5,
  extremeVolume24hUsd: 500_000,
  extremeTurnoverRatio: 10,
  minHolders: 100,
  maxTop10Pct: 50,
  minTrackedWallets: 2,
  maxMetricAgeMs: 30 * 60_000,
  maxHolderAgeMs: 2 * 3_600_000,
  dedupeWindowMs: 24 * 3_600_000,
  maxAlertsPerRun: 5,
  candidateScanLimit: 60,
} as const;

const BLOCKING_RISK_FLAGS = new Set(['HONEYPOT', 'MINT_AUTHORITY_ACTIVE', 'FREEZE_AUTHORITY_ACTIVE']);

export interface MarketBreakoutInput {
  blacklisted: boolean;
  metricAgeMs: number;
  marketCapUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  holderAgeMs: number | null;
  holders: number | null;
  top10Pct: number | null;
  riskFlags: readonly string[] | null;
  trackedWallets24h: number;
}

export interface MarketBreakoutVerdict {
  eligible: boolean;
  reason: string | null;
  turnoverRatio: number;
  trigger: 'TRACKED_WALLETS' | 'EXTREME_VOLUME' | null;
}

export function evaluateMarketBreakout(input: MarketBreakoutInput): MarketBreakoutVerdict {
  const R = MARKET_BREAKOUT_RULES;
  if (input.blacklisted) return { eligible: false, reason: 'BLACKLISTED', turnoverRatio: 0, trigger: null };
  if (!Number.isFinite(input.metricAgeMs) || input.metricAgeMs < 0 || input.metricAgeMs > R.maxMetricAgeMs) {
    return { eligible: false, reason: 'METRIC_STALE', turnoverRatio: 0, trigger: null };
  }
  const { marketCapUsd: mc, liquidityUsd: liq, volume24hUsd: vol } = input;
  if (mc == null || liq == null || vol == null || !Number.isFinite(mc) || !Number.isFinite(liq) || !Number.isFinite(vol) || liq <= 0) {
    return { eligible: false, reason: 'MARKET_DATA_MISSING', turnoverRatio: 0, trigger: null };
  }
  if (mc < R.minMarketCapUsd || mc > R.maxMarketCapUsd) {
    return { eligible: false, reason: 'MARKET_CAP_OUT_OF_RANGE', turnoverRatio: vol / liq, trigger: null };
  }
  if (liq < R.minLiquidityUsd) {
    return { eligible: false, reason: 'THIN_LIQUIDITY', turnoverRatio: vol / liq, trigger: null };
  }
  const turnoverRatio = Math.round((vol / liq) * 10) / 10;
  if (vol < R.minVolume24hUsd || turnoverRatio < R.minTurnoverRatio) {
    return { eligible: false, reason: 'LOW_TURNOVER', turnoverRatio, trigger: null };
  }
  if (input.holderAgeMs == null || input.holderAgeMs < 0 || input.holderAgeMs > R.maxHolderAgeMs) {
    return { eligible: false, reason: 'HOLDERS_STALE', turnoverRatio, trigger: null };
  }
  if (input.holders == null || input.holders < R.minHolders) {
    return { eligible: false, reason: 'FEW_HOLDERS', turnoverRatio, trigger: null };
  }
  if (input.top10Pct == null || input.top10Pct > R.maxTop10Pct) {
    return { eligible: false, reason: 'HIGH_CONCENTRATION', turnoverRatio, trigger: null };
  }
  if (!input.riskFlags) {
    return { eligible: false, reason: 'RISK_MISSING', turnoverRatio, trigger: null };
  }
  if (input.riskFlags.some((f) => BLOCKING_RISK_FLAGS.has(f))) {
    return { eligible: false, reason: 'RISK_BLOCKED', turnoverRatio, trigger: null };
  }
  if (input.trackedWallets24h >= R.minTrackedWallets) {
    return { eligible: true, reason: null, turnoverRatio, trigger: 'TRACKED_WALLETS' };
  }
  if (vol >= R.extremeVolume24hUsd && turnoverRatio >= R.extremeTurnoverRatio) {
    return { eligible: true, reason: null, turnoverRatio, trigger: 'EXTREME_VOLUME' };
  }
  return { eligible: false, reason: 'NO_BREAKOUT_TRIGGER', turnoverRatio, trigger: null };
}

export interface MarketBreakoutSummary {
  scanned: number;
  alertsCreated: number;
  deduped: number;
}

const num = (v: { toString(): string } | null | undefined) => (v == null ? null : Number(v.toString()));
const fmtUsd = (v: number) => (v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M` : `$${Math.round(v / 1_000)}K`);

export async function scanMarketBreakouts(db: PrismaClient, now: Date = new Date()): Promise<MarketBreakoutSummary> {
  const R = MARKET_BREAKOUT_RULES;
  const summary: MarketBreakoutSummary = { scanned: 0, alertsCreated: 0, deduped: 0 };
  if (typeof db.tokenMetric?.findMany !== 'function' || typeof db.alert?.create !== 'function') return summary;

  const metricSince = new Date(now.getTime() - R.maxMetricAgeMs);
  const recentMetrics = await db.tokenMetric.findMany({
    where: {
      at: { gte: metricSince, lte: now },
      marketCapUsd: { gte: R.minMarketCapUsd, lte: R.maxMarketCapUsd },
      liquidityUsd: { gte: R.minLiquidityUsd },
      volume24hUsd: { gte: R.minVolume24hUsd },
      token: { blacklisted: false },
    },
    orderBy: [{ volume24hUsd: 'desc' }, { at: 'desc' }],
    take: R.candidateScanLimit,
    include: {
      token: {
        select: {
          id: true,
          mint: true,
          symbol: true,
          name: true,
          blacklisted: true,
          holders: { orderBy: { at: 'desc' }, take: 1 },
          risk: { orderBy: { at: 'desc' }, take: 1 },
        },
      },
    },
  });

  const seenTokens = new Set<string>();
  const unique = recentMetrics.filter((m) => {
    if (seenTokens.has(m.tokenId)) return false;
    seenTokens.add(m.tokenId);
    return true;
  });
  summary.scanned = unique.length;
  if (!unique.length) return summary;

  const tokenIds = unique.map((m) => m.tokenId);
  const walletSince = new Date(now.getTime() - 24 * 3_600_000);
  const [recentTrades, existingAlerts] = await Promise.all([
    typeof db.walletTrade?.findMany === 'function'
      ? db.walletTrade.findMany({
          where: {
            tokenId: { in: tokenIds },
            at: { gte: walletSince, lte: now },
            wallet: { active: true, researchReview: { not: 'REJECTED' } },
          },
          select: { tokenId: true, walletId: true },
        })
      : Promise.resolve([]),
    db.alert.findMany({
      where: {
        kind: 'MARKET_BREAKOUT',
        refId: { in: tokenIds },
        createdAt: { gte: new Date(now.getTime() - R.dedupeWindowMs) },
      },
      select: { refId: true },
    }),
  ]);

  const walletsByToken = new Map<string, Set<string>>();
  for (const tr of recentTrades) {
    let set = walletsByToken.get(tr.tokenId);
    if (!set) {
      set = new Set();
      walletsByToken.set(tr.tokenId, set);
    }
    set.add(tr.walletId);
  }
  const alertedIds = new Set(existingAlerts.map((a) => a.refId).filter((x): x is string => Boolean(x)));

  for (const m of unique) {
    if (summary.alertsCreated >= R.maxAlertsPerRun) break;
    const t = m.token;
    const h = t.holders[0] ?? null;
    const rk = t.risk[0] ?? null;
    const trackedCount = walletsByToken.get(t.id)?.size ?? 0;

    const verdict = evaluateMarketBreakout({
      blacklisted: t.blacklisted,
      metricAgeMs: now.getTime() - m.at.getTime(),
      marketCapUsd: num(m.marketCapUsd),
      liquidityUsd: num(m.liquidityUsd),
      volume24hUsd: num(m.volume24hUsd),
      holderAgeMs: h ? now.getTime() - h.at.getTime() : null,
      holders: h?.holders ?? null,
      top10Pct: h?.top10Pct ?? null,
      riskFlags: rk ? rk.flags : null,
      trackedWallets24h: trackedCount,
    });
    if (!verdict.eligible) continue;

    if (alertedIds.has(t.id)) {
      summary.deduped++;
      continue;
    }

    const mc = num(m.marketCapUsd)!;
    const liq = num(m.liquidityUsd)!;
    const vol = num(m.volume24hUsd)!;
    const symbol = sanitizeUntrusted(t.symbol, 24) || t.mint.slice(0, 6);
    const triggerText =
      verdict.trigger === 'TRACKED_WALLETS'
        ? `${trackedCount} tracked wallets active (24h)`
        : `${verdict.turnoverRatio}x vol/liq breakout`;

    await db.alert.create({
      data: {
        kind: 'MARKET_BREAKOUT',
        priority: 'WATCH',
        refType: 'TOKEN',
        refId: t.id,
        title: `${symbol}: volume breakout (${fmtUsd(vol)} 24h vol, ${fmtUsd(mc)} cap)`,
        body: `${triggerText}. Liquidity ${fmtUsd(liq)} (${verdict.turnoverRatio}x turnover), ${h!.holders} holders, top 10 hold ${Math.round(h!.top10Pct)}% (reported). Detected from live market activity without requiring a fixed X topic. Research signal only — not a safety guarantee or trade recommendation.`,
        createdAt: now,
      },
    });
    alertedIds.add(t.id);
    summary.alertsCreated++;
  }

  return summary;
}
