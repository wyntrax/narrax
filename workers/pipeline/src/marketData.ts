import type { Prisma, PrismaClient } from '@narra/database';
import { sanitizeUntrusted, LATEST_EVIDENCE_MAX_AGE_MS } from '@narra/shared';
import { MarketDataError, WSOL_MINT, tokenRisk, type LaunchSource, type MarketQuoteSource, type MarketSnapshot, type TokenInfo, type TokenInfoSource, type SnapshotOmissionReason } from '@narra/market-data';
import type { DeveloperHoldingSource } from './developerHoldings';
import {refreshTokenMetadata,type MetadataSource} from './tokenMetadata';
import {discoveryPriceCandidates} from './walletDiscovery';
import { storeMarketSnapshot } from './marketSnapshot';
import { pruneExpiredMetricProvenance, pruneExpiredTokenMetadata, pruneStaleTokenSnapshots, pruneExpiredWalletTrades } from './metricRetention';
import { SOL_HISTORY_PREFIX } from './walletResearchEvidence';
import { COVERAGE_LIMITS, readSocialPriority, saveResearchDiagnostics, SOCIAL_INFO_CURSOR_KEY } from './researchDiagnostics';
import {refreshHolderFallback,holderFallbackBudget,type HolderFailureReasons} from './holderFallback';
import type {HolderRpcSource} from './holderRpc';
import {EARLY_RULES} from '@narra/token-intel';

/** Starting values. None is validated against outcomes, and each should become an admin-editable setting. */
export const MARKET_DATA_LIMITS = {
  /** A new pool below this liquidity is ignored, so junk launches never become rows. Opportunities still need 20K. */
  launchMinLiquidityUsd: 5_000,
  maxLaunchesPerRun: 20,
  /** Total refresh budget. General coverage rotates across runs. */
  maxTokensPerRun: 150,
  /** Of those, at most this many go to tokens with an early-radar measurement still open (see the refresh set below), so they cannot crowd out everything else. */
  maxEarlyRadarTokensPerRun: 100,
  /** Rotating coverage for completed wallet-discovery scans. Most have no pair; keep a small rotation. */
  maxDiscoveryTokensPerRun: 10,
  /** Never-priced narrative candidates: newest first. Most have no DEX pair; half the old budget. */
  maxUnpricedTokensPerRun: 5,
  /** Placeholder tokens with no resolved symbol: bounded retries for metadata backfill. */
  maxUnknownTokensPerRun: 5,
  /** Recent tracked-wallet tokens rotate independently of the general backlog. */
  maxWalletTokensPerRun: 25,
  /** Dedicated token-info slots so active wallet-flow tokens receive fresh risk/holder metadata. */
  maxWalletInfoSlots: 6,
  walletFlowWindowMs: 60 * 60_000,
  walletFlowMinSol: 0.25,
  walletFlowPriceFreshMs: 10 * 60_000,
  /** Bounded lane for active monitors and top narratives. Half is reserved for narrative tokens. */
  maxFocusTokensPerRun: 50,
  /** Only the strongest active narratives feed the focus lane; this keeps the set small enough to refresh often. */
  maxFocusNarratives: 8,
  focusNarrativeWindowMs: 24 * 3_600_000,
  /** Do not spend a focus slot on a token that already satisfies the 15-minute price gate. */
  focusRefreshAfterMs: 15 * 60_000,
  /** Slow-source calls per run. At the 15 s GeckoTerminal pace this covers about 4.5 min, inside the 5-minute schedule. */
  maxInfoCallsPerRun: 18,
  /** How long a token-info lookup (holders, authorities, risk) is reused. */
  infoRefreshMs: 30 * 60_000,
  /** Two completed dead-pool reads (no matching pair or unusable liquidity) trigger this backoff. */
  quoteFailureLimit: 2,
  quoteQuarantineMs: 6 * 3_600_000,
  /** A token with a price row this recent stays in the refresh set. */
  activeWindowMs: 24 * 3_600_000,
  quoteBatch: 30,
} as const;

export const SOL_PRICE_KEY = 'market.solUsd';
export const DISCOVERY_PRICE_CURSOR_KEY = 'market.walletDiscoveryPriceCursor';
export const GENERAL_PRICE_CURSOR_KEY = 'market.generalPriceCursor';
export const INFO_CURSOR_KEY = 'market.infoCursor';
export const SOCIAL_PRICE_CURSOR_KEY = 'market.socialPriceCursor';
export const WALLET_PRICE_CURSOR_KEY = 'market.walletPriceCursor';
export const WALLET_INFO_CURSOR_KEY = 'market.walletInfoCursor';

export type PriceCoverageLane = 'outcomes' | 'discovery' | 'wallets' | 'social' | 'launches' | 'focus' | 'unpriced' | 'general';
export interface PriceCoverageCounts {
  selected: number;
  written: number;
  unavailable: number;
  failed: number;
  notRequested: number;
}

export interface MarketDataDeps {
  holderFallback?: HolderRpcSource | null;
  metadata?: MetadataSource | null;
  developerHoldings?: DeveloperHoldingSource | null;
  quotes: MarketQuoteSource;
  /** Optional. Without it no holder or risk rows are written, so tokens stay unranked (fail closed). */
  info: TokenInfoSource | null;
  /** Optional. Without it new launches are only found through wallet activity. */
  launches: LaunchSource | null;
}

export interface MarketDataSummary {
  launchesSeen: number;
  tokensCreated: number;
  tokensConsidered: number;
  launchTokensSelected: number;
  generalTokensSelected: number;
  socialTokensSelected: number;
  socialInfoCalls: number;
  tokensWithPrice: number;
  /** Legacy total: includes unavailable data, failed requests and unrequested batches. See priceCoverage. */
  tokensWithoutData: number;
  priceCoverage: Record<PriceCoverageLane, PriceCoverageCounts>;
  priceOmissions: Partial<Record<PriceCoverageLane, Partial<Record<SnapshotOmissionReason, number>>>>;
  metricsWritten: number;
  fdvUsedAsMarketCap: number;
  infoCalls: number;
  infoUnavailable: number;
  holderRowsWritten: number;
  holderFallbackAttempts: number;
  holderFallbackWritten: number;
  holderFallbackUnknown: number;
  holderFallbackThrottled: number;
  /** Price-lane candidates offered to the market-run fallback (the radar cohort is excluded). */
  holderFallbackCandidates: number;
  /** Candidates already inside the 60-minute gate, so no RPC work was needed. */
  holderFallbackFresh: number;
  /** Eligible candidates left unrefreshed because the per-run budget or deadline ran out. */
  holderFallbackDeferred: number;
  /** 1 when the wall-clock deadline, not the per-run count, stopped the work. */
  holderFallbackDeadlineHit: number;
  /** Tokens retried on the fallback endpoint after a provider-level primary rejection. */
  holderFallbackFailovers: number;
  /** ISO time the primary endpoint is skipped until, or null when it is in use. */
  holderFallbackPrimaryCooldownUntil: string | null;
  /** Per-reason failure counts for attempts that produced no fresh observation. */
  holderFallbackReasons: HolderFailureReasons;
  riskRowsWritten: number;
  solUsd: number | null;
  /** Failures that invalidate collected prices or holder rows. */
  errors: string[];
  /** Optional enrichment failures (developer holdings) that do not invalidate collected prices. */
  enrichmentErrors: string[];
}

const errText = (source: string, e: unknown) => `${source}: ${e instanceof MarketDataError ? `${e.kind} (${e.message})` : (e as Error).message}`;
const clean = (s: string, max: number) => sanitizeUntrusted(s, max);

/**
 * Keeps token rows, price rows, holder rows and risk rows current from the market data sources.
 * Rules: a missing price, liquidity, volume or holder figure is never replaced by zero (the row is skipped), token
 * names and symbols are sanitized before storage, and this job only writes research data. It has no access to orders,
 * positions or execution. Source errors are collected in the summary and never stop the other steps.
 */
export async function refreshMarketData(
  db: PrismaClient, deps: MarketDataDeps, now: Date = new Date(),
  opts: { maxTokens?: number; maxInfoCalls?: number } = {},
): Promise<MarketDataSummary> {
  const L = MARKET_DATA_LIMITS;
  const emptyCoverage = (): PriceCoverageCounts => ({ selected: 0, written: 0, unavailable: 0, failed: 0, notRequested: 0 });
  const out: MarketDataSummary = { launchesSeen: 0, tokensCreated: 0, tokensConsidered: 0, launchTokensSelected: 0, generalTokensSelected: 0, socialTokensSelected: 0, socialInfoCalls: 0, tokensWithPrice: 0, tokensWithoutData: 0, priceCoverage: { outcomes: emptyCoverage(), discovery: emptyCoverage(), wallets: emptyCoverage(), social: emptyCoverage(), launches: emptyCoverage(), focus: emptyCoverage(), unpriced: emptyCoverage(), general: emptyCoverage() }, priceOmissions: {}, metricsWritten: 0, fdvUsedAsMarketCap: 0, infoCalls: 0, infoUnavailable: 0, holderRowsWritten: 0, holderFallbackAttempts:0,holderFallbackWritten:0,holderFallbackUnknown:0,holderFallbackThrottled:0,holderFallbackCandidates:0,holderFallbackFresh:0,holderFallbackDeferred:0,holderFallbackDeadlineHit:0,holderFallbackFailovers:0,holderFallbackPrimaryCooldownUntil:null,holderFallbackReasons:{RATE_LIMITED:0,UNAVAILABLE:0,INVALID_OR_INCOMPLETE:0,STALE:0,TOO_LARGE:0},riskRowsWritten: 0, solUsd: null, errors: [], enrichmentErrors: [] };
  if(deps.metadata){try{await refreshTokenMetadata(db,deps.metadata,now);}catch(e){out.errors.push(errText('token metadata',e));}}

  // 1. SOL/USD, kept in one settings row so every later consumer reads the same number.
  try {
    // Wrapped SOL's deepest pool is SOL/USD and legitimately has no market cap, so a reference price is read without
    // requiring the fields a token snapshot needs. Sources that only implement getSnapshots keep the old behavior.
    const solPriceUsd = deps.quotes.getReferencePrices
      ? (await deps.quotes.getReferencePrices([WSOL_MINT])).get(WSOL_MINT)
      : (await deps.quotes.getSnapshots([WSOL_MINT])).get(WSOL_MINT)?.priceUsd;
    if (solPriceUsd != null && Number.isFinite(solPriceUsd) && solPriceUsd > 0) {
      const value = { priceUsd: solPriceUsd, at: now.toISOString(), source: deps.quotes.name };
      await db.systemSetting.upsert({ where: { key: SOL_PRICE_KEY }, create: { key: SOL_PRICE_KEY, value }, update: { value } });
      // Keep timestamped observations for delayed swaps and 30-day history backfills.
      // A later reference price must never be applied to an earlier trade.
      const key = `${SOL_HISTORY_PREFIX}${value.at}`;
      await db.systemSetting.upsert({ where: { key }, create: { key, value }, update: {} });
      await db.systemSetting.deleteMany({ where: { key: { gte: `${SOL_HISTORY_PREFIX}0`, lt: `${SOL_HISTORY_PREFIX}${new Date(+now-35*86_400_000).toISOString()}` } } });
      out.solUsd = solPriceUsd;
    } else out.errors.push('sol price: no usable data');
  } catch (e) { out.errors.push(errText('sol price', e)); }

  // 2. Launch detection. New pools with real liquidity become token rows, so a narrative can find a token the moment it exists.
  const launchMints: string[] = [];
  if (deps.launches) {
    try {
      const pools = await deps.launches.getNewPools();
      out.launchesSeen = pools.length;
      for (const p of pools.filter(p=>p.liquidityUsd!=null&&p.liquidityUsd>=L.launchMinLiquidityUsd).slice(0, L.maxLaunchesPerRun)) {
        if (p.liquidityUsd == null || p.liquidityUsd < L.launchMinLiquidityUsd) continue;
        try {
          const existing = await db.token.findUnique({ where: { mint: p.mint }, select: { id: true, symbol: true, createdOnChainAt: true, blacklisted: true } });
          if (existing?.blacklisted) continue;
          const symbol = clean(p.symbol, 32), name = clean(p.name, 64);
          if (!existing) {
            await db.token.create({ data: { mint: p.mint, symbol: symbol || 'UNKNOWN', name: name || 'Unknown', createdOnChainAt: p.createdAt } });
            out.tokensCreated++;
          } else {
            const patch: Prisma.TokenUpdateInput = {};
            if (existing.symbol === 'UNKNOWN' && symbol) { patch.symbol = symbol; patch.name = name || symbol; }
            if (!existing.createdOnChainAt) patch.createdOnChainAt = p.createdAt;
            if (Object.keys(patch).length) await db.token.update({ where: { id: existing.id }, data: patch });
          }
          launchMints.push(p.mint);
        } catch (e) { out.errors.push(errText(`launch ${p.mint.slice(0, 6)}`, e)); }
      }
    } catch (e) { out.errors.push(errText(deps.launches.name, e)); }
  }

  // 3. Preserve outcome/discovery reservations, give launches and unpriced narrative
  // candidates bounded first-observation slots, then rotate the general backlog.
  // The internal override is used by isolated integration fixtures; production uses the fixed 150-token budget.
  const cap = opts.maxTokens ?? L.maxTokensPerRun;
  const tokenSelect = { id: true, mint: true, symbol: true, createdOnChainAt: true, marketQuoteFailures: true, marketQuarantineUntil: true, marketPriorityUntil: true, risk: { orderBy: { at: 'desc' }, take: 1, select: { at: true } } } satisfies Prisma.TokenSelect;
  const quoteEligible: Prisma.TokenWhereInput = { OR: [{ marketQuarantineUntil: null }, { marketQuarantineUntil: { lte: now } }] };
  const waiting = await db.earlyRadarMeasurement.findMany({ where: { status: 'PENDING' }, orderBy: [{ nextCheckAt: 'asc' }, { id: 'asc' }], take: 500, select: { outcome: { select: { tokenId: true } } } });
  const priorityIds = [...new Set(waiting.map((w) => w.outcome.tokenId))].slice(0, Math.min(L.maxEarlyRadarTokensPerRun, cap));
  if (process.env.SMART_MONEY_RESEARCH_ENABLED === 'true' && priorityIds.length < cap) {
    const research = await db.walletResearchMeasurement.findMany({ where: { status: 'PENDING' }, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], take: 100, select: { signal: { select: { tokenId: true } } } });
    priorityIds.push(...[...new Set(research.map(r => r.signal.tokenId))].filter(id => !priorityIds.includes(id)).slice(0,Math.min(10,cap-priorityIds.length)));
  }
  const priority = priorityIds.length
    ? await db.token.findMany({ where: { id: { in: priorityIds }, blacklisted: false, mint: { not: WSOL_MINT }, AND: [quoteEligible] }, orderBy: { id: 'asc' }, take: cap, select: tokenSelect })
    : [];
  // Discovery cannot judge early buyers without both an initial and a later price.
  // Reserve at most half the remaining slots and rotate, including tokens already priced.
  const cursorRow = await db.systemSetting.findUnique({ where: { key: DISCOVERY_PRICE_CURSOR_KEY } });
  const cursor = typeof cursorRow?.value === 'string' ? cursorRow.value : null;
  const discoveryIds = await discoveryPriceCandidates(db, now, Math.min(L.maxDiscoveryTokensPerRun, Math.floor((cap - priority.length) / 2)), priority.map(t => t.id), cursor);
  const discoveryRows = discoveryIds.length ? await db.token.findMany({ where: { id: { in: discoveryIds }, blacklisted: false, mint: { not: WSOL_MINT }, AND: [quoteEligible] }, select: tokenSelect }) : [];
  const discoveryById = new Map(discoveryRows.map(t => [t.id, t]));
  const discovery = discoveryIds.flatMap(id => { const token = discoveryById.get(id); return token ? [token] : []; });
  const priorIds = [...priority, ...discovery].map(t => t.id);
  const walletBudget = Math.min(L.maxWalletTokensPerRun, Math.floor((cap-priorIds.length)/2));
  const walletCursor = await readCursor(db,WALLET_PRICE_CURSOR_KEY);
  const flowFreshCutoff = new Date(+now - L.walletFlowPriceFreshMs);
  const flowWindowStart = new Date(+now - L.walletFlowWindowMs);
  const flowBudget = Math.min(10, Math.floor(walletBudget / 2));
  const flowPriority = flowBudget ? await db.token.findMany({
    where: {
      blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: priorIds }, AND: [quoteEligible],
      metrics: { none: { at: { gte: flowFreshCutoff } } },
      walletTrades: {
        some: {
          at: { gte: flowWindowStart, lte: now },
          OR: [
            { wallet: { active: true, researchReview: 'APPROVED' } },
            { amountSol: { gte: L.walletFlowMinSol }, wallet: { active: true, researchReview: { not: 'REJECTED' } } },
          ],
        },
      },
    },
    orderBy: { id: 'desc' }, take: flowBudget, select: tokenSelect,
  }) : [];
  const flowPriorityIds = flowPriority.map(t => t.id);
  const rotatingWalletBudget = walletBudget - flowPriority.length;
  const walletWhere: Prisma.TokenWhereInput = { blacklisted:false, mint:{not:WSOL_MINT}, id:{notIn:[...priorIds, ...flowPriorityIds]}, AND:[quoteEligible],
    walletTrades:{some:{at:{gte:new Date(+now-L.activeWindowMs),lte:now},wallet:{active:true,researchReview:{not:'REJECTED'}}}} };
  const rotatingWallets = rotatingWalletBudget ? await db.token.findMany({where:{AND:[walletWhere,...(walletCursor?[{id:{gt:walletCursor}}]:[])]},orderBy:{id:'asc'},take:rotatingWalletBudget,select:tokenSelect}) : [];
  if (walletCursor && rotatingWallets.length<rotatingWalletBudget) rotatingWallets.push(...await db.token.findMany({where:{AND:[walletWhere,{id:{lte:walletCursor}}]},orderBy:{id:'asc'},take:rotatingWalletBudget-rotatingWallets.length,select:tokenSelect}));
  const wallets = [...flowPriority, ...rotatingWallets];
  const walletPriorityIds = new Set(wallets.map(t => t.id));
  priorIds.push(...wallets.map(t=>t.id));
  const socialIds = await readSocialPriority(db, now);
  const socialCursor = await readCursor(db, SOCIAL_PRICE_CURSOR_KEY);
  const sortedSocialIds = [...socialIds].sort();
  const rotatedSocialIds = socialCursor ? [...sortedSocialIds.filter(id => id > socialCursor), ...sortedSocialIds.filter(id => id <= socialCursor)] : sortedSocialIds;
  const socialRows = socialIds.length ? await db.token.findMany({ where: { id: { in: socialIds, notIn: priorIds }, blacklisted: false, mint: { not: WSOL_MINT }, AND: [quoteEligible] }, select: tokenSelect }) : [];
  const socialById = new Map(socialRows.map(t => [t.id, t]));
  const social = rotatedSocialIds.flatMap(id => { const t = socialById.get(id); return t ? [t] : []; })
    .slice(0, Math.min(COVERAGE_LIMITS.maxSocialPriceSlots, Math.floor((cap - priorIds.length) / 2)));
  out.socialTokensSelected = social.length;
  priorIds.push(...social.map(t => t.id));
  const launchBudget = Math.min(L.maxLaunchesPerRun, Math.floor((cap - priorIds.length) / 2));
  const launches = launchBudget ? await db.token.findMany({
    where: { blacklisted: false, mint: { in: launchMints, not: WSOL_MINT }, id: { notIn: priorIds } },
    orderBy: { id: 'desc' }, take: launchBudget, select: tokenSelect,
  }) : [];
  out.launchTokensSelected = launches.length;
  const reservedIds = [...priorIds, ...launches.map(t => t.id)];
  // A token with no price row at all is invisible to every screen, and the id-ordered cap below would take older ids
  // first, so a freshly linked candidate could age out of the set before its first reading. Give unpriced narrative
  // candidates a first price ahead of the general set, newest token id first. The budget is deliberately small: most
  // never-priced narrative tokens have no DEX pair and would otherwise consume half of every run without a write.
  const unpricedBudget = reservedIds.length >= cap ? 0 : Math.min(L.maxUnpricedTokensPerRun, Math.ceil((cap - reservedIds.length) / 2));
  const unpriced = unpricedBudget ? await db.token.findMany({
    where: { blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: reservedIds }, metrics: { none: {} }, narratives: { some: {} }, AND: [quoteEligible] },
    orderBy: { id: 'desc' }, take: unpricedBudget, select: tokenSelect,
  }) : [];
  const takenBeforeFocus = [...reservedIds, ...unpriced.map(t => t.id)];

  // A bounded focus lane protects explicit user interest and the strongest live narratives
  // from the general backlog. It is scheduling only: no evidence or admission rule changes.
  const focusBudget = Math.min(L.maxFocusTokensPerRun, Math.max(0, cap - takenBeforeFocus.length));
  // Reserve half the focus lane for top narratives; user monitors, priorities and
  // opportunities keep the other half instead of filling every slot first.
  const userFocusBudget = Math.ceil(focusBudget / 2);
  const focusFreshCutoff = new Date(now.getTime() - L.focusRefreshAfterMs);
  const focus: typeof priority = [];
  const focusIds = new Set<string>();
  const addFocus = (rows: typeof priority, limit = focusBudget) => {
    for (const token of rows) {
      if (focus.length >= limit) return;
      if (focusIds.has(token.id)) continue;
      focusIds.add(token.id);
      focus.push(token);
    }
  };
  if (focusBudget) {
    addFocus(await db.token.findMany({
      where: { blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: takenBeforeFocus }, marketPriorityUntil: { gt: now }, metrics: { none: { at: { gte: focusFreshCutoff } } }, AND: [quoteEligible] },
      orderBy: { marketPriorityUntil: 'desc' }, take: userFocusBudget, select: tokenSelect,
    }), userFocusBudget);
    if (focus.length < userFocusBudget) {
      const monitors = await db.researchMonitor.findMany({
        where: { active: true, OR: [{ mint: { not: null } }, { narrativeSlug: { not: null } }] },
        orderBy: { updatedAt: 'desc' }, take: 500, select: { mint: true, narrativeSlug: true },
      });
      const watchedMints = [...new Set(monitors.map(m => m.mint).filter((m): m is string => !!m))];
      const watchedSlugs = [...new Set(monitors.map(m => m.narrativeSlug).filter((s): s is string => !!s))];
      if (watchedMints.length || watchedSlugs.length) {
        addFocus(await db.token.findMany({
          where: {
            blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: [...takenBeforeFocus, ...focusIds] }, metrics: { none: { at: { gte: focusFreshCutoff } } },
            AND: [quoteEligible, { OR: [
              ...(watchedMints.length ? [{ mint: { in: watchedMints } }] : []),
              ...(watchedSlugs.length ? [{ narratives: { some: { narrative: { slug: { in: watchedSlugs } } } } }] : []),
            ] }],
          },
          orderBy: { id: 'desc' }, take: userFocusBudget - focus.length, select: tokenSelect,
        }), userFocusBudget);
      }
    }
    if (focus.length < userFocusBudget) {
      addFocus(await db.token.findMany({
        where: {
          blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: [...takenBeforeFocus, ...focusIds] }, metrics: { none: { at: { gte: focusFreshCutoff } } },
          AND: [quoteEligible, {
            OR: [
              { opportunities: { some: { score: { gte: 50 }, createdAt: { gte: new Date(now.getTime() - 3 * 3_600_000) } } } },
              { opportunities: { some: { analyses: { some: { decisions: { some: { outcome: { isFinal: false } } } } } } } },
            ],
          }],
        },
        orderBy: { id: 'desc' }, take: userFocusBudget - focus.length, select: tokenSelect,
      }), userFocusBudget);
    }
    if (focus.length < focusBudget) {
      const topNarratives = await db.narrative.findMany({
        where: { stage: { in: ['EMERGING', 'ACCELERATING'] }, updatedAt: { gte: new Date(now.getTime() - L.focusNarrativeWindowMs) } },
        orderBy: [{ score: 'desc' }, { velocity: 'desc' }], take: L.maxFocusNarratives, select: { id: true },
      });
      if (topNarratives.length) {
        const relations = await db.narrativeTokenRelation.findMany({
          where: {
            narrativeId: { in: topNarratives.map(n => n.id) },
            token: { blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: [...takenBeforeFocus, ...focusIds] }, metrics: { none: { at: { gte: focusFreshCutoff } } }, AND: [quoteEligible] },
          },
          orderBy: [{ ogScore: 'desc' }, { confidence: 'desc' }],
          take: Math.max(1, (focusBudget - focus.length) * 4),
          select: { tokenId: true },
        });
        const ids = [...new Set(relations.map(r => r.tokenId))].slice(0, focusBudget - focus.length);
        if (ids.length) {
          const rows = await db.token.findMany({ where: { id: { in: ids } }, select: tokenSelect });
          const byId = new Map(rows.map(t => [t.id, t]));
          addFocus(ids.flatMap(id => { const t = byId.get(id); return t ? [t] : []; }), focusBudget);
        }
      }
    }
  }
  const takenIds = [...takenBeforeFocus, ...focus.map(t => t.id)];
  // Priced/active tokens rotate by id. Placeholder tokens with no resolved symbol are a separate, tiny lane:
  // production holds tens of thousands of them and almost none has a DEX pair, so an unbounded UNKNOWN branch
  // spends the general budget on NO_MATCHING_PAIR. Keep a few retries for metadata backfill.
  const generalWhere: Prisma.TokenWhereInput = {
      blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: takenIds }, symbol: { not: 'UNKNOWN' },
      AND: [quoteEligible, { OR: [
         { mint: { in: launchMints } },
         // Retry young pools even when the first quote was unavailable and the
         // next launch page no longer contains them. Age here is a pool proxy.
         { createdOnChainAt: { gte: new Date(now.getTime() - L.activeWindowMs), lte: now } },
         { metrics: { some: { at: { gte: new Date(now.getTime() - L.activeWindowMs) } } } },
         // Resolving a wallet token's name must not remove it from market-price collection.
         { walletTrades: { some: { at: { gte: new Date(now.getTime() - L.activeWindowMs) } } } },
        { narratives: { some: { narrative: { stage: { not: 'DEAD' } } } } }, { positions: { some: { status: 'OPEN' } } },
      ] }],
    };
  const unknownWhere: Prisma.TokenWhereInput = { blacklisted: false, mint: { not: WSOL_MINT }, id: { notIn: takenIds }, symbol: 'UNKNOWN', AND: [quoteEligible] };
  const generalCursor = await readCursor(db, GENERAL_PRICE_CURSOR_KEY);
  const remaining = cap - takenIds.length;
  const unknownBudget = Math.min(L.maxUnknownTokensPerRun, remaining);
  // Newest placeholders first: the recent ones are the plausible metadata backfills. Ancient UNKNOWN tokens
  // never rotate into this lane, so they cannot crowd out priced tokens again.
  const unknown = unknownBudget > 0 ? await db.token.findMany({
    where: unknownWhere, orderBy: { id: 'desc' }, take: unknownBudget, select: tokenSelect,
  }) : [];
  const knownRemaining = remaining - unknown.length;
  const rest = knownRemaining <= 0 ? [] : await db.token.findMany({
    where: { AND: [generalWhere, ...(generalCursor ? [{ id: { gt: generalCursor } }] : [])] },
    orderBy: { id: 'asc' }, take: knownRemaining, select: tokenSelect,
  });
  if (generalCursor && rest.length < knownRemaining) rest.push(...await db.token.findMany({
    where: { AND: [generalWhere, { id: { lte: generalCursor } }] },
    orderBy: { id: 'asc' }, take: knownRemaining - rest.length, select: tokenSelect,
  }));
  const generalTokens = [...unknown, ...rest];
  out.generalTokensSelected = generalTokens.length;
  const tokens = [...priority, ...discovery, ...wallets, ...social, ...launches, ...unpriced, ...focus, ...generalTokens];
  out.tokensConsidered = tokens.length;

  // 4. Prices. One batch failing does not lose the others, and a 429 stops the step.
  const snaps = new Map<string, MarketSnapshot>();
  const attempted = new Set<string>();
  // Diagnostic request state is separate from cursor advancement (throttled batches must retry).
  const requests = new Map<string, 'completed' | 'failed'>();
  const omissions = new Map<string, SnapshotOmissionReason>();
  const mints = tokens.map((t) => t.mint);
  for (let i = 0; i < mints.length; i += L.quoteBatch) {
    const batch = mints.slice(i, i + L.quoteBatch);
    try {
      const read = deps.quotes.getSnapshotsWithDiagnostics
        ? await deps.quotes.getSnapshotsWithDiagnostics(batch)
        : { snapshots: await deps.quotes.getSnapshots(batch), omissions: new Map<string, SnapshotOmissionReason>() };
      for (const [k, v] of read.snapshots) snaps.set(k, v);
      for (const [mint, reason] of read.omissions) omissions.set(mint, reason);
      for (const mint of batch) requests.set(mint, 'completed');
    } catch (e) {
      for (const mint of batch) requests.set(mint, 'failed');
      out.errors.push(errText(deps.quotes.name, e));
      if (e instanceof MarketDataError && e.kind === 'rate_limited') break;
    }
    // Missing quotes and token-specific failures must not pin the cursor forever;
    // provider throttling leaves this batch and all unattempted batches in place.
    for (const mint of mints.slice(i, i + L.quoteBatch)) attempted.add(mint);
  }
  // Dead-pool backoff covers the unpriced, general, focus and discovery lanes.
  // Social, launches, outcomes and wallets still get their attempt unless another
  // lane already quarantined them.
  const DEAD_QUOTE_REASONS = new Set<SnapshotOmissionReason>(['NO_MATCHING_PAIR', 'INVALID_PAIR', 'LIQUIDITY_UNAVAILABLE']);
  for (const t of [...unpriced, ...generalTokens, ...focus, ...discovery]) {
    if (snaps.has(t.mint)) {
      if (t.marketQuoteFailures !== 0 || t.marketQuarantineUntil) {
        await db.token.update({ where: { id: t.id }, data: { marketQuoteFailures: 0, marketQuarantineUntil: null } });
      }
      continue;
    }
    if (requests.get(t.mint) !== 'completed') continue;
    const reason = omissions.get(t.mint);
    if (!reason || !DEAD_QUOTE_REASONS.has(reason)) continue;
    const failures = t.marketQuoteFailures + 1;
    const data: Prisma.TokenUpdateInput = { marketQuoteFailures: failures };
    if (failures >= L.quoteFailureLimit) data.marketQuarantineUntil = new Date(now.getTime() + L.quoteQuarantineMs);
    await db.token.update({ where: { id: t.id }, data });
  }
  const lanes = { outcomes: priority, discovery, wallets, social, launches, focus, unpriced, general: generalTokens };
  for (const lane of Object.keys(lanes) as PriceCoverageLane[]) {
    const counts = out.priceCoverage[lane];
    counts.selected = lanes[lane].length;
    for (const token of lanes[lane]) {
      if (snaps.has(token.mint)) counts.written++;
      else if (requests.get(token.mint) === 'completed') {
        counts.unavailable++;
        const reasons = out.priceOmissions[lane] ??= {};
        const reason = omissions.get(token.mint) ?? 'UNSPECIFIED';
        reasons[reason] = (reasons[reason] ?? 0) + 1;
      }
      else if (requests.get(token.mint) === 'failed') counts.failed++;
      else counts.notRequested++;
    }
  }
  for (const t of tokens) {
    const s = snaps.get(t.mint);
    if (!s) { out.tokensWithoutData++; continue; }
    out.tokensWithPrice++;
    // Tie provider provenance to the exact metric row. Older/imported rows never inherit this trust.
    await db.$transaction(tx => storeMarketSnapshot(tx, t.id, s, deps.quotes.name, now), { timeout: 30_000, maxWait: 10_000 });
    out.metricsWritten++;
    if (s.marketCapIsFdv) out.fdvUsedAsMarketCap++;
    const patch: Prisma.TokenUpdateInput = {};
    const symbol = clean(s.symbol, 32);
    if (t.symbol === 'UNKNOWN' && symbol) { patch.symbol = symbol; patch.name = clean(s.name, 64) || symbol; }
    // Pool creation is the earliest on-chain time the free sources give. It is a proxy for token age, not the mint time.
    if (!t.createdOnChainAt && s.pairCreatedAt) patch.createdOnChainAt = s.pairCreatedAt;
    if (Object.keys(patch).length) await db.token.update({ where: { id: t.id }, data: patch });
  }

  // 5. Holders and risk. Original issuing-wallet balances are measured separately through RPC where supported;
  // missing or failed attribution remains unknown, never zero.
  if (deps.info) {
    const infoCursor = await readCursor(db, INFO_CURSOR_KEY);
    const eligible = tokens
      .filter((t) => snaps.has(t.mint) && (!t.risk[0] || now.getTime() - t.risk[0].at.getTime() >= L.infoRefreshMs))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    // Allow paid Onchain API configurations (e.g. CoinGecko Analyst) to raise the per-run cap up to 120.
    const infoCap = Math.max(0, Math.min(120, Math.floor(opts.maxInfoCalls ?? L.maxInfoCallsPerRun)));
    const socialInfoCursor = await readCursor(db, SOCIAL_INFO_CURSOR_KEY);
    const socialEligible = eligible.filter(t => socialIds.includes(t.id));
    const socialDue = (socialInfoCursor ? [...socialEligible.filter(t => t.id > socialInfoCursor), ...socialEligible.filter(t => t.id <= socialInfoCursor)] : socialEligible)
      .slice(0, Math.min(COVERAGE_LIMITS.maxSocialInfoSlots, Math.floor(infoCap / 2)));
    const socialDueIds = new Set(socialDue.map(t => t.id));
    const walletInfoCursor = await readCursor(db, WALLET_INFO_CURSOR_KEY);
    const walletInfoEligible = eligible.filter(t => walletPriorityIds.has(t.id) && !socialDueIds.has(t.id));
    const walletInfoCap = Math.min(L.maxWalletInfoSlots, Math.max(0, Math.floor((infoCap - socialDue.length) / 2)));
    const walletInfoDue = (walletInfoCursor ? [...walletInfoEligible.filter(t => t.id > walletInfoCursor), ...walletInfoEligible.filter(t => t.id <= walletInfoCursor)] : walletInfoEligible)
      .slice(0, walletInfoCap);
    const walletInfoDueIds = new Set(walletInfoDue.map(t => t.id));
    const generalEligible = eligible.filter(t => !socialDueIds.has(t.id) && !walletInfoDueIds.has(t.id));
    const generalDue = (infoCursor ? [...generalEligible.filter(t => t.id > infoCursor), ...generalEligible.filter(t => t.id <= infoCursor)] : generalEligible)
      .slice(0, infoCap - socialDue.length - walletInfoDue.length);
    const due = [...socialDue, ...walletInfoDue, ...generalDue];
    let developerLookups = 0;
    for (const t of due) {
      const s = snaps.get(t.mint)!;
      let info: TokenInfo | null;
      const cursorKey = socialDueIds.has(t.id) ? SOCIAL_INFO_CURSOR_KEY : walletInfoDueIds.has(t.id) ? WALLET_INFO_CURSOR_KEY : INFO_CURSOR_KEY;
      try {
        out.infoCalls++;
        if (socialDueIds.has(t.id)) out.socialInfoCalls++;
        info = await deps.info.getTokenInfo(t.mint);
      } catch (e) {
        out.errors.push(errText(deps.info.name, e));
        if (e instanceof MarketDataError && e.kind === 'rate_limited') break;
        await writeCursor(db, cursorKey, t.id);
        continue;
      }
      const created = t.createdOnChainAt ?? s.pairCreatedAt;
      let devHoldingPct: number | null = null;
      if (deps.developerHoldings && developerLookups++ < 3) {
        try {
          const holding = await deps.developerHoldings.getHolding(t.mint);
          if (holding) {
            devHoldingPct = holding.holdingPct;
            const key = `research.developerHolding.${t.id}`;
            const value = { ...holding, at: now.toISOString(), relatedWalletsIncluded: false };
            await db.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
          }
        } catch (e) { out.enrichmentErrors.push(errText('developer holdings', e)); }
      }
      const pairAgeMinutes = created ? (now.getTime() - created.getTime()) / 60_000 : null;
      const holderAt = info?.holdersUpdatedAt === undefined ? now : info.holdersUpdatedAt;
      const holdersFresh = holderAt != null && Number.isFinite(+holderAt) && +holderAt <= +now && +now-+holderAt <= LATEST_EVIDENCE_MAX_AGE_MS.holders;
      const risk = tokenRisk({
        liquidityUsd: s.liquidityUsd, holders: holdersFresh ? info?.holders ?? null : null, top10Pct: holdersFresh ? info?.top10Pct ?? null : null, devHoldingPct,
        mintAuthorityActive: info?.mintAuthorityActive ?? null, freezeAuthorityActive: info?.freezeAuthorityActive ?? null,
        isHoneypot: info?.isHoneypot ?? null, pairAgeMinutes,
      });
      if (!info) { out.infoUnavailable++; risk.flags.push('INFO_UNAVAILABLE'); }
      if (info && !holdersFresh) risk.flags.push('HOLDER_OBSERVATION_STALE_OR_UNKNOWN');
      // A holder row needs both numbers. With either missing, nothing is written and the token stays unranked.
      if (info && info.holders != null && info.top10Pct != null) {
        const key=`research.holders.${t.id}`,value={mint:t.mint,source:deps.info.name,sourceAt:holderAt&&Number.isFinite(+holderAt)?holderAt.toISOString():null,retrievedAt:now.toISOString(),holders:info.holders,top10Pct:info.top10Pct,devHoldingPct};
        const previous=(await db.systemSetting.findUnique({where:{key},select:{value:true}}))?.value as {sourceAt?:string|null}|null;
        // A cached Gecko response cannot overwrite newer RPC provenance.
        if(!previous?.sourceAt||(value.sourceAt&&Date.parse(value.sourceAt)>=Date.parse(previous.sourceAt))){
          await db.systemSetting.upsert({where:{key},create:{key,value},update:{value}});
        }
        if (holderAt && Number.isFinite(+holderAt) && +holderAt<=+now) {
          await db.tokenHolderMetric.create({ data: { tokenId: t.id, holders: info.holders, top10Pct: info.top10Pct, devHoldingPct, at: holderAt } });
          out.holderRowsWritten++;
        }
      }
      await db.tokenRiskMetric.create({ data: { tokenId: t.id, riskScore: risk.riskScore, flags: risk.flags, at: now } });
      out.riskRowsWritten++;
      await writeCursor(db, cursorKey, t.id);
    }
  }
  // Complete on-chain holder observations for a bounded subset that can still reach an early profile.
  // Failed/missing RPC evidence never changes the stored observation time.
  if(deps.holderFallback){
    // The radar cohort (social priority) is refreshed by the holder-refresh job. This run only
    // tops up price-lane tokens outside it, so the two jobs never compete for the same RPC budget.
    const cohort=new Set(socialIds);
    const reachable=(t:typeof tokens[number])=>{
      const s=snaps.get(t.mint),created=t.createdOnChainAt??s?.pairCreatedAt;
      const age=created?(+now-+created)/60000:null;
      return !!s&&s.marketCapUsd>=EARLY_RULES.minMarketCapUsd&&s.marketCapUsd<EARLY_RULES.maxMarketCapUsd&&age!=null&&
        [EARLY_RULES.trencher,EARLY_RULES.holder].some(p=>s.liquidityUsd>=p.minLiquidityUsd&&s.liquidityUsd/s.marketCapUsd>=p.minLiquidityToCap&&age>=p.minAgeMinutes&&age<=p.maxAgeMinutes);
    };
    const candidates=tokens.filter(t=>!cohort.has(t.id)&&(reachable(t)||(walletPriorityIds.has(t.id)&&(snaps.get(t.mint)?.liquidityUsd??0)>=20_000)));
    Object.assign(out,await refreshHolderFallback(db,deps.holderFallback,candidates,undefined,{...holderFallbackBudget(),priorityIds:[...flowPriorityIds]}));
  }
  // Advance only through attempted members of each rotating group.
  const lastDiscovery = discoveryIds.filter(id => attempted.has(discoveryById.get(id)?.mint ?? '')).at(-1);
  if (lastDiscovery) await writeCursor(db, DISCOVERY_PRICE_CURSOR_KEY, lastDiscovery);
  const lastWallet = rotatingWallets.filter(t=>attempted.has(t.mint)).at(-1);
  if (lastWallet) await writeCursor(db,WALLET_PRICE_CURSOR_KEY,lastWallet.id);
  const lastGeneral = rest.filter(t => attempted.has(t.mint)).at(-1);
  if (lastGeneral) await writeCursor(db, GENERAL_PRICE_CURSOR_KEY, lastGeneral.id);
  const lastSocial = social.filter(t => attempted.has(t.mint)).at(-1);
  if (lastSocial) await writeCursor(db, SOCIAL_PRICE_CURSOR_KEY, lastSocial.id);
  await pruneExpiredMetricProvenance(db, now);
  await pruneExpiredTokenMetadata(db, now);
  await pruneStaleTokenSnapshots(db, now);
  await pruneExpiredWalletTrades(db, now);
  await saveResearchDiagnostics(db, 'market', now, out);
  return out;
}

async function readCursor(db: PrismaClient, key: string): Promise<string | null> {
  const row = await db.systemSetting.findUnique({ where: { key } });
  return typeof row?.value === 'string' ? row.value : null;
}
async function writeCursor(db: PrismaClient, key: string, value: string): Promise<void> {
  await db.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** SOL/USD from the last refresh. Throws when it is missing or older than `maxAgeMs`, so callers fail closed. */
export async function readSolUsd(db: PrismaClient, now: Date = new Date(), maxAgeMs = 15 * 60_000): Promise<number> {
  const row = await db.systemSetting.findUnique({ where: { key: SOL_PRICE_KEY } });
  const v = row?.value as { priceUsd?: unknown; at?: unknown } | null | undefined;
  const price = typeof v?.priceUsd === 'number' && Number.isFinite(v.priceUsd) && v.priceUsd > 0 ? v.priceUsd : null;
  const at = typeof v?.at === 'string' ? new Date(v.at) : null;
  if (price == null || !at || Number.isNaN(at.getTime())) throw new Error('SOL/USD price is not available');
  if (now.getTime() - at.getTime() > maxAgeMs) throw new Error('SOL/USD price is stale');
  return price;
}
