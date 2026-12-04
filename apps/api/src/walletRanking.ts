import { Prisma, type PrismaClient } from '@narra/database';
import { WalletAutomationSummary, WalletPerformance, WalletRankingPage, isFreshTimestamp, parseFlowSuitability, walletHistoryCoverage, type WalletEntryBand } from '@narra/shared';

function parseAutomation(intelligenceValue: unknown): WalletAutomationSummary | null {
  if (!intelligenceValue || typeof intelligenceValue !== 'object' || Array.isArray(intelligenceValue)) return null;
  const parsed = WalletAutomationSummary.safeParse((intelligenceValue as { automation?: unknown }).automation);
  return parsed.success ? parsed.data : null;
}

export type WalletRankingSort = 'default' | 'pnl' | 'profitFactor' | 'size';

/** Accepts either high Wilson win-rate confidence (>=50%) or strong asymmetric profitability (PF >= 1.8, WR >= 35%, zero dead bags). */
function hasPerformanceConfidence(band: WalletPerformance['bands'][number]): boolean {
  if ((band.winRateLowerBound ?? 0) >= 0.5) return true;
  return (band.profitFactor ?? 0) >= 1.8 && (band.winRate ?? 0) >= 0.35 && (band.deadBagPositions ?? 0) === 0;
}

/** Minimum conviction size (SOL) required for REVIEW_READY so micro-bet spray wallets never qualify. */
export const REVIEW_MIN_POSITION_SOL = 0.1;

export function rankingReasons(performance: WalletPerformance, band: WalletPerformance['bands'][number], history: unknown, now: Date, linked: boolean, developer: boolean, minMedianPositionSol = REVIEW_MIN_POSITION_SOL, automated = false) {
  const reasons: string[] = [];
  const scope = performance.bands?.find((b) => b.band === 'ALL') ?? band;
  const { historyComplete, deepLiveSample } = walletHistoryCoverage(performance, history, now, band);
  if (!historyComplete && !deepLiveSample) reasons.push('HISTORY_INCOMPLETE');
  if (!isFreshTimestamp(performance.checkedAt,now,45*60_000)) reasons.push('PERFORMANCE_STALE');
  if (!isFreshTimestamp(performance.lastTradeAt,now,7*86_400_000)) reasons.push('ACTIVITY_STALE');
  if (performance.capped) reasons.push('TRADE_LIMIT');
  const unmatchedLimit = scope.closedPositions >= 10 ? Math.floor(scope.closedPositions * 0.1) : 0;
  if (performance.invalidTrades || performance.unmatchedSells > unmatchedLimit) reasons.push('INCOMPLETE_COST_BASIS');
  const minBandCloses = scope !== band && scope.closedPositions >= 10 && scope.closedTokens >= 3 && scope.observedDays >= 3 ? 5 : 10;
  if (scope.closedPositions < 10 || band.closedPositions < minBandCloses || band.closedTokens < 3 || band.observedDays < 3) reasons.push('SMALL_SAMPLE');
  const effectiveMinSize = minMedianPositionSol === 0 ? 0 : Math.max(minMedianPositionSol, REVIEW_MIN_POSITION_SOL);
  if (band.medianClosedPositionSol == null) reasons.push('POSITION_SIZE_UNKNOWN');
  else if (effectiveMinSize > 0 && new Prisma.Decimal(band.medianClosedPositionSol).lt(effectiveMinSize)) reasons.push('SMALL_POSITIONS');
  if (band.realisedPnlSol===null || new Prisma.Decimal(band.realisedPnlSol).lte(0) || (band.medianRoi??0)<=0) reasons.push('POSITIVE_RESULTS_REQUIRED');
  const deadBags = band.deadBagPositions ?? 0;
  const deadBagCostExceedsPnl = deadBags > 0 && band.deadBagCostSol != null && band.realisedPnlSol != null && new Prisma.Decimal(band.realisedPnlSol).minus(band.deadBagCostSol).lte(0);
  const excessiveDeadBags = deadBags >= 10 && deadBags / Math.max(1, band.closedPositions) >= 0.25;
  if (deadBagCostExceedsPnl || excessiveDeadBags) reasons.push('DEAD_BAG_OVERHANG');
  if (!hasPerformanceConfidence(band)) reasons.push('LOW_WIN_CONFIDENCE');
  const smallCap = performance.bands?.find((b) => b.band === 'SMALL_CAP');
  const smallCapProven = !!smallCap && smallCap.closedPositions >= 5 && smallCap.closedTokens >= 3 && smallCap.observedDays >= 3 &&
    hasPerformanceConfidence(smallCap) && smallCap.realisedPnlSol !== null &&
    new Prisma.Decimal(smallCap.realisedPnlSol).gt(0) && (smallCap.medianRoi ?? 0) > 0 && (smallCap.fastCloseRate ?? 0) <= 0.5;
  const knownCapSample = (scope.entryCapKnownPositions ?? 0) >= 5;
  if (band.band==='UNKNOWN' || band.band==='OVER_1M' || (band.band==='ALL' && knownCapSample && !smallCapProven)) reasons.push('SMALL_CAP_UNPROVEN');
  if ((band.fastCloseRate??0)>0.5) reasons.push('FAST_EXITS');
  if (automated) reasons.push('AUTOMATED_BEHAVIOR');
  if (linked) reasons.push('LINKED_WALLETS');
  if (developer) reasons.push('KNOWN_DEPLOYER');
  return { historyComplete, reasons };
}

/** Weak/medium timing-only links can transitively chain unrelated wallets into one mega-cluster; only funding links or HIGH-confidence timing links mark LINKED_WALLETS. */
export function isLinkedCluster(wallet: { clusterId: string | null; cluster?: { label: string | null; confidence: string } | null }): boolean {
  if (!wallet.clusterId) return false;
  return !(wallet.cluster?.label === 'timing' && wallet.cluster?.confidence !== 'HIGH');
}

/** Bounded cohort, deterministic rank within it. Never ranks by token growth or promotes operator review. */
export async function walletRanking(db: PrismaClient, now: Date, band: WalletEntryBand, limit: number, status: 'ALL' | 'REVIEW_READY' | 'OBSERVING' = 'ALL', minMedianPositionSol = 0.01, flowOnly = false, excludeAutomated = false, sort: WalletRankingSort = 'default') {
  const wallets = await db.trackedWallet.findMany({ where: { active: true, researchReview: { not: 'REJECTED' } },
    orderBy: { id: 'asc' }, take: 501, select: { id: true, address: true, label: true, researchReview: true, clusterId: true, cluster: { select: { label: true, confidence: true } } } });
  const cohort = wallets.slice(0,500);
  const [settings, developers] = await Promise.all([
    db.systemSetting.findMany({ where: { key: { in: ['wallet.evaluation.pipeline', ...cohort.flatMap(w=>[`wallet.performance.${w.id}`,`wallet.history.${w.id}`,`wallet.intelligence.${w.id}`])] } } }),
    db.token.findMany({ where: { deployer: { in: cohort.map(w=>w.address) } }, distinct: ['deployer'], select: { deployer: true } }),
  ]);
  const values = new Map(settings.map(s=>[s.key,s.value])), devs = new Set(developers.map(t=>t.deployer));
  const items = cohort.flatMap(w=>{
    const parsed = WalletPerformance.safeParse(values.get(`wallet.performance.${w.id}`));
    if (!parsed.success) return [];
    const performance = parsed.data.bands.find(b=>b.band===band);
    if (!performance?.positions) return [];
    // Positive minimums filter every evaluation group, before counts and limit.
    // Zero disables the size filter so unknown evidence remains inspectable.
    if (minMedianPositionSol > 0 && (performance.medianClosedPositionSol == null ||
      new Prisma.Decimal(performance.medianClosedPositionSol).lt(minMedianPositionSol))) return [];
    const linked = isLinkedCluster(w), developer = devs.has(w.address);
    const automation = parseAutomation(values.get(`wallet.intelligence.${w.id}`));
    const { reasons, historyComplete } = rankingReasons(parsed.data,performance,values.get(`wallet.history.${w.id}`),now,linked,developer,minMedianPositionSol,automation?.automated ?? false);
    const flow = parseFlowSuitability(parsed.data, values.get(`wallet.history.${w.id}`), now);
    return [{ address:w.address,label:w.label,review:w.researchReview,status:reasons.length?'OBSERVING' as const:'REVIEW_READY' as const,
      reasons,historyComplete,linked,developer,checkedAt:parsed.data.checkedAt,performance,
      flowSuitable:flow.suitable,flowReasons:flow.reasons,flowMetrics:flow.metrics,automation }];
  });
  const metricOrder = (a: typeof items[number], b: typeof items[number]) => {
    if (sort === 'pnl') return new Prisma.Decimal(b.performance.realisedPnlSol??'-999999').cmp(a.performance.realisedPnlSol??'-999999');
    if (sort === 'profitFactor') return (b.performance.profitFactor??-1)-(a.performance.profitFactor??-1);
    if (sort === 'size') return new Prisma.Decimal(b.performance.medianClosedPositionSol??'-1').cmp(a.performance.medianClosedPositionSol??'-1');
    return (b.performance.winRateLowerBound??-1)-(a.performance.winRateLowerBound??-1);
  };
  items.sort((a,b)=>Number(b.status==='REVIEW_READY')-Number(a.status==='REVIEW_READY') ||
    Number(!(b.automation?.automated ?? false))-Number(!(a.automation?.automated ?? false)) ||
    (sort === 'default' ? Number(b.historyComplete)-Number(a.historyComplete) : 0) ||
    metricOrder(a,b) ||
    new Prisma.Decimal(b.performance.realisedPnlSol??'0').cmp(a.performance.realisedPnlSol??'0') || a.address.localeCompare(b.address));
  const pipeline = WalletRankingPage.shape.pipeline.safeParse(values.get('wallet.evaluation.pipeline'));
  const counts = { reviewReady: items.filter(w=>w.status==='REVIEW_READY').length, observing: items.filter(w=>w.status==='OBSERVING').length,
    flowSuitable: items.filter(w=>w.flowSuitable).length, automated: items.filter(w=>w.automation?.automated).length };
  const filtered = items.filter(w=>(!flowOnly||w.flowSuitable) && (!excludeAutomated||!w.automation?.automated) && (status==='ALL'||w.status===status));
  return { asOf: now.toISOString(), band, windowDays: 30 as const, total: filtered.length, capped: wallets.length>500 || filtered.length>limit,
    minMedianPositionSol, counts, pipeline: pipeline.success?pipeline.data:null,items:filtered.slice(0,limit) };
}
