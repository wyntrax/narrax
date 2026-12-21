import type { PrismaClient } from '@narra/database';
import { walletQualifications } from '@narra/worker-pipeline';

const n = (v: { toString(): string } | null | undefined) => (v == null ? null : Number(v.toString()));

export interface TrackedActivityWallet {
  address: string;
  label: string | null;
  score: number | null;
  netSol: number;
  lastTradeAt: Date;
  qualified: boolean;
  pnlSol: number | null;
}

export interface TrackedWalletActivityView {
  walletCount: number;
  qualifiedCount: number;
  netFlowSol: number;
  wallets: TrackedActivityWallet[];
}

const samplePnlSol = (sample: unknown): number | null => {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return null;
  const pnl = (sample as { pnlSol?: unknown }).pnlSol;
  return typeof pnl === 'number' && Number.isFinite(pnl) ? Math.round(pnl * 100) / 100 : null;
};

/**
 * Shared 24h net-buyer activity from active, non-rejected, non-automated tracked wallets.
 * Explicitly annotates each wallet's qualification status and 30d recorded PnL so UI surfaces
 * never conflate raw tracked-wallet swaps with published `WalletResearchSignal` flows.
 */
export async function trackedWalletActivity(
  db: PrismaClient,
  tokenIds: string[],
  now: Date,
): Promise<Map<string, TrackedWalletActivityView>> {
  const out = new Map<string, TrackedWalletActivityView>();
  if (!tokenIds.length || typeof db.walletTrade?.findMany !== 'function') return out;

  const since = new Date(now.getTime() - 24 * 3_600_000);
  const trades = await db.walletTrade.findMany({
    where: {
      tokenId: { in: tokenIds },
      at: { gte: since, lte: now },
      wallet: { active: true, researchReview: { not: 'REJECTED' } },
    },
    select: {
      tokenId: true,
      side: true,
      amountSol: true,
      at: true,
      wallet: {
        select: {
          id: true,
          address: true,
          label: true,
          active: true,
          researchReview: true,
          profile: { select: { score: true } },
        },
      },
    },
    orderBy: { at: 'desc' },
    take: 1000,
  });
  if (!trades.length) return out;

  const uniqueWallets = [
    ...new Map(
      trades.map((t) => [
        t.wallet.id,
        {
          id: t.wallet.id,
          active: t.wallet.active ?? true,
          researchReview: t.wallet.researchReview ?? 'PENDING',
        },
      ]),
    ).values(),
  ];

  const canReadSettings = typeof db.systemSetting?.findMany === 'function';
  const [intelRows, qualifications] = await Promise.all([
    canReadSettings
      ? db.systemSetting.findMany({
          where: { key: { in: uniqueWallets.map((w) => `wallet.intelligence.${w.id}`) } },
          select: { key: true, value: true },
        })
      : Promise.resolve([]),
    canReadSettings
      ? walletQualifications(db, uniqueWallets, now)
      : Promise.resolve(new Map<string, { eligible: boolean; sample: unknown }>()),
  ]);

  const automatedIds = new Set<string>();
  for (const row of intelRows) {
    const v = row.value as { automation?: { automated?: unknown } } | null;
    if (v?.automation?.automated === true) automatedIds.add(row.key.slice('wallet.intelligence.'.length));
  }

  const byToken = new Map<
    string,
    Map<
      string,
      {
        address: string;
        label: string | null;
        score: number | null;
        netSol: number;
        lastTradeAt: Date;
        qualified: boolean;
        pnlSol: number | null;
      }
    >
  >();

  for (const t of trades) {
    if (automatedIds.has(t.wallet.id)) continue;
    const sol = n(t.amountSol) ?? 0;
    const signed = t.side === 'BUY' ? sol : -sol;
    let map = byToken.get(t.tokenId);
    if (!map) {
      map = new Map();
      byToken.set(t.tokenId, map);
    }
    const cur = map.get(t.wallet.id);
    if (cur) {
      cur.netSol += signed;
      if (t.at > cur.lastTradeAt) cur.lastTradeAt = t.at;
    } else {
      const qual = qualifications.get(t.wallet.id);
      map.set(t.wallet.id, {
        address: t.wallet.address,
        label: t.wallet.label,
        score: t.wallet.profile?.score ?? null,
        netSol: signed,
        lastTradeAt: t.at,
        qualified: qual?.eligible === true,
        pnlSol: samplePnlSol(qual?.sample),
      });
    }
  }

  for (const [tokenId, map] of byToken) {
    const buyers = [...map.values()]
      .filter((w) => w.netSol > 0)
      .sort(
        (a, b) =>
          Number(b.qualified) - Number(a.qualified) ||
          b.netSol - a.netSol ||
          (b.score ?? -1) - (a.score ?? -1),
      );
    if (!buyers.length) continue;
    const netFlowSol = Math.round(buyers.reduce((s, w) => s + w.netSol, 0) * 100) / 100;
    const qualifiedCount = buyers.filter((w) => w.qualified).length;
    out.set(tokenId, {
      walletCount: buyers.length,
      qualifiedCount,
      netFlowSol,
      wallets: buyers.slice(0, 5).map((w) => ({ ...w, netSol: Math.round(w.netSol * 100) / 100 })),
    });
  }
  return out;
}
