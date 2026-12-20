export interface CloneShieldCandidate {
  mint: string;
  symbol: string;
  name: string;
  liquidityUsd: number;
  pairCreatedAt: string | null;
  dexId: string | null;
}

export interface CloneShieldReport {
  status: 'POTENTIAL_CLONE' | 'CANONICAL' | 'NO_RIVALS';
  isPotentialClone: boolean;
  reason: string | null;
  liquidityRatio: number | null;
  competingCount: number;
  canonical: {
    mint: string;
    symbol: string;
    name: string;
    liquidityUsd: number;
    dexId: string | null;
  } | null;
}

const SKIP_SYMBOLS = new Set(['UNKNOWN', 'SOL', 'WSOL', 'USDC', 'USDT', 'BTC', 'ETH']);

function ageHours(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts) || ts > nowMs) return null;
  return (nowMs - ts) / 3_600_000;
}

/**
 * Evaluates whether a token may be a vampire copycat sharing the same ticker as a much deeper
 * or older tracked pool. Adapted from coingecko-seeker's evaluateCloneShield using Narrax's
 * stored market evidence (zero extra external API calls).
 */
export function evaluateCloneShield(
  target: CloneShieldCandidate,
  rivals: readonly CloneShieldCandidate[],
  now = new Date(),
): CloneShieldReport {
  const sym = target.symbol.trim().toUpperCase();
  if (!sym || sym.length < 2 || SKIP_SYMBOLS.has(sym)) {
    return { status: 'NO_RIVALS', isPotentialClone: false, reason: null, liquidityRatio: null, competingCount: 0, canonical: null };
  }

  const bestByMint = new Map<string, CloneShieldCandidate>();
  for (const r of rivals) {
    if (!r.mint || r.mint === target.mint) continue;
    if (r.symbol.trim().toUpperCase() !== sym) continue;
    const prev = bestByMint.get(r.mint);
    if (!prev || r.liquidityUsd > prev.liquidityUsd) {
      bestByMint.set(r.mint, r);
    }
  }

  const sorted = [...bestByMint.values()].sort((a, b) => b.liquidityUsd - a.liquidityUsd).slice(0, 4);
  const strongest = sorted[0];
  if (!strongest) {
    return { status: 'NO_RIVALS', isPotentialClone: false, reason: null, liquidityRatio: null, competingCount: 0, canonical: null };
  }

  const liquidityRatio = target.liquidityUsd > 0
    ? Math.round((strongest.liquidityUsd / target.liquidityUsd) * 10) / 10
    : strongest.liquidityUsd > 1_000 ? 999 : 0;

  const nowMs = +now;
  const targetAge = ageHours(target.pairCreatedAt, nowMs);
  const rivalAge = ageHours(strongest.pairCreatedAt, nowMs);
  const rivalIsMuchOlder = rivalAge !== null && targetAge !== null && rivalAge > targetAge * 2;

  const isPotentialClone = strongest.liquidityUsd >= 25_000 && (liquidityRatio >= 3 || (liquidityRatio >= 1.5 && rivalIsMuchOlder));
  if (isPotentialClone) {
    const dexLabel = strongest.dexId ? ` on ${strongest.dexId}` : '';
    const ratioLabel = liquidityRatio >= 100 ? '100x+' : `${liquidityRatio.toFixed(1)}x`;
    return {
      status: 'POTENTIAL_CLONE',
      isPotentialClone: true,
      reason: `Another $${sym} pool${dexLabel} has ${ratioLabel} deeper tracked liquidity ($${Math.round(strongest.liquidityUsd).toLocaleString()}). This mint may be a copycat.`,
      liquidityRatio,
      competingCount: sorted.length,
      canonical: {
        mint: strongest.mint,
        symbol: strongest.symbol,
        name: strongest.name,
        liquidityUsd: strongest.liquidityUsd,
        dexId: strongest.dexId,
      },
    };
  }

  return {
    status: 'CANONICAL',
    isPotentialClone: false,
    reason: null,
    liquidityRatio,
    competingCount: sorted.length,
    canonical: null,
  };
}
