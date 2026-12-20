import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '@narra/database';
import type {MarketQuoteSource} from '@narra/market-data';
import {isSolanaAddress,tokenImageUrl} from '@narra/shared';
import { makeAuthenticate, type AccountDeps } from './account';
import { IdCursor, Limit, decodeCursor, encodeCursor, likeEscape } from './paging';
import { ScreenerQuery, isScreenerRequest, runScreener } from './screener';
import { canReadFeature, featureDecision, requireFeature } from './entitlements/access';
import {marketEvidence,marketTokenImage,marketTokenImages,observation} from './marketEvidence';
import {evaluateCloneShield} from './cloneShield';
import { tokenHistory } from './tokenHistory';
import { walletScorePage } from './walletScorePage';
import {radarSafetyViews} from './radarSafetyView';
import {latestEvidenceViews} from './latestEvidence';
import {tokenMarketStatus,visibleTokenWhere} from './tokenVisibility';

const n = (v: { toString(): string } | null | undefined) => (v == null ? null : Number(v.toString()));
const Paging = z.object({ limit: Limit, cursor: IdCursor.optional() });
const OppCursor = z.tuple([z.number().finite(), z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)]);

type OpportunitySmartMoneyView = {
  walletCount: number;
  netFlowSol: number;
  wallets: { address: string; label: string | null; score: number | null; netSol: number; lastTradeAt: Date }[];
};

async function opportunitySmartMoneyViews(db: PrismaClient, tokenIds: string[], now: Date): Promise<Map<string, OpportunitySmartMoneyView>> {
  const out = new Map<string, OpportunitySmartMoneyView>();
  if (!tokenIds.length || typeof db.walletTrade?.findMany !== 'function') return out;
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const trades = await db.walletTrade.findMany({
    where: {
      tokenId: { in: tokenIds },
      at: { gte: since, lte: now },
      wallet: { active: true, researchReview: { not: 'REJECTED' } },
    },
    select: {
      tokenId: true, side: true, amountSol: true, at: true,
      wallet: { select: { id: true, address: true, label: true, profile: { select: { score: true } } } },
    },
    orderBy: { at: 'desc' },
    take: 1000,
  });
  if (!trades.length) return out;
  const walletIds = [...new Set(trades.map(t => t.wallet.id))];
  const intelRows = typeof db.systemSetting?.findMany === 'function'
    ? await db.systemSetting.findMany({ where: { key: { in: walletIds.map(id => `wallet.intelligence.${id}`) } }, select: { key: true, value: true } })
    : [];
  const automatedIds = new Set<string>();
  for (const row of intelRows) {
    const v = row.value as { automation?: { automated?: unknown } } | null;
    if (v?.automation?.automated === true) automatedIds.add(row.key.slice('wallet.intelligence.'.length));
  }
  const byToken = new Map<string, Map<string, { address: string; label: string | null; score: number | null; netSol: number; lastTradeAt: Date }>>();
  for (const t of trades) {
    if (automatedIds.has(t.wallet.id)) continue;
    const sol = n(t.amountSol) ?? 0;
    const signed = t.side === 'BUY' ? sol : -sol;
    let map = byToken.get(t.tokenId);
    if (!map) { map = new Map(); byToken.set(t.tokenId, map); }
    const cur = map.get(t.wallet.id);
    if (cur) {
      cur.netSol += signed;
      if (t.at > cur.lastTradeAt) cur.lastTradeAt = t.at;
    } else {
      map.set(t.wallet.id, { address: t.wallet.address, label: t.wallet.label, score: t.wallet.profile?.score ?? null, netSol: signed, lastTradeAt: t.at });
    }
  }
  for (const [tokenId, map] of byToken) {
    const buyers = [...map.values()].filter(w => w.netSol > 0).sort((a, b) => b.netSol - a.netSol || (b.score ?? -1) - (a.score ?? -1));
    if (!buyers.length) continue;
    const netFlowSol = Math.round(buyers.reduce((s, w) => s + w.netSol, 0) * 100) / 100;
    out.set(tokenId, {
      walletCount: buyers.length,
      netFlowSol,
      wallets: buyers.slice(0, 5).map(w => ({ ...w, netSol: Math.round(w.netSol * 100) / 100 })),
    });
  }
  return out;
}

/** Read-only endpoints that feed the UI. Market data is shared; positions and trades are scoped to the signed-in user. */
export function registerReadRoutes(app: FastifyInstance, deps: Pick<AccountDeps, 'db' | 'verifier' | 'now'> & {marketQuotes?: MarketQuoteSource}): void {
  const db: PrismaClient = deps.db;
  const now = deps.now ?? (() => new Date());
  const opts = { preHandler: makeAuthenticate(deps), config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const bad = { error: 'INVALID_INPUT' } as const;
  /** A manual quote keeps the token in the worker's bounded focus lane for two hours. */
  const REFRESH_PRIORITY_MS = 2 * 60 * 60_000;

  app.get('/v1/narratives', opts, async (req, reply) => {
    const q = z.object({ limit: Limit, cursor: IdCursor.optional(), stage: z.enum(['SEED', 'EMERGING', 'ACCELERATING', 'MAINSTREAM', 'SATURATED', 'DECAYING', 'DEAD']).optional() }).safeParse(req.query);
    if (!q.success) return reply.code(400).send(bad);
    if (q.data.cursor && !(await db.narrative.count({ where: { id: q.data.cursor } }))) return reply.code(400).send(bad);
    const at = now();
    const rows = await db.narrative.findMany({
      where: q.data.stage ? { stage: q.data.stage } : {}, orderBy: [{ score: 'desc' }, { id: 'asc' }], take: q.data.limit + 1,
      ...(q.data.cursor ? { cursor: { id: q.data.cursor }, skip: 1 } : {}),
      include: { _count: { select: { tokens: { where: { token: visibleTokenWhere(at) } } } } },
    });
    const page = rows.slice(0, q.data.limit);
    return {
      items: page.map(({ _count, summary: _s, ...r }) => ({ ...r, tokenCount: _count.tokens })),
      nextCursor: rows.length > q.data.limit ? page[page.length - 1]!.id : null,
    };
  });

  app.get('/v1/narratives/:slug', opts, async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const at = now();
    const r = await db.narrative.findUnique({
      where: { slug },
      include: {
        metrics: { orderBy: { at: 'desc' }, take: 1 },
        // Only creators attributed to this narrative, capped so a busy narrative
        // cannot ship an unbounded payload. Originators sort first (enum order).
        creators: { orderBy: [{ role: 'asc' }, { id: 'asc' }], take: 50, include: { creator: { select: { platform: true, handle: true } } } },
        tokens: { where: { token: visibleTokenWhere(at) }, orderBy: { ogScore: 'desc' }, take: 20, include: { token: { select: { id: true, mint: true, symbol: true, name: true, metrics: { orderBy: { at: 'desc' }, take: 1 } } } } },
      },
    });
    if (!r) return reply.code(404).send({ error: 'NOT_FOUND' });
    const { metrics, creators, tokens, ...narrative } = r;
    const images=await marketTokenImages(db,tokens.map(t=>t.token));
    return {
      ...narrative, latestMetric: metrics[0] ?? null,
      creators: creators.map((c) => ({ platform: c.creator.platform, handle: c.creator.handle, role: c.role })),
      tokens: tokens.map((t) => {
        const m = t.token.metrics[0];
        return { mint: t.token.mint, symbol: t.token.symbol, name: t.token.name, imageUrl:images.get(t.token.id)??null, relation: t.relation, ogScore: t.ogScore, confidence: t.confidence, marketCapUsd: n(m?.marketCapUsd), liquidityUsd: n(m?.liquidityUsd) };
      }),
    };
  });

  app.get('/v1/opportunities', opts, async (req, reply) => {
    const q = z.object({ limit: Limit, cursor: z.string().max(300).optional() }).safeParse(req.query);
    if (!q.success) return reply.code(400).send(bad);
    const after = q.data.cursor ? decodeCursor(q.data.cursor, OppCursor) : null;
    if (q.data.cursor && !after) return reply.code(400).send(bad);
    const me = req.userId!;
    const shared = await canReadFeature(db, me, 'research.opportunities', now(), entry => req.log.info(entry, 'research access decision'));
    if (shared) q.data.limit = Math.min(q.data.limit, (await featureDecision(db, me, 'research.opportunities', now())).pageLimit);
    // Newest 500, then the latest per token, then best score first (ties by id). Pages are cut from that list, so the list is
    // limited to the newest 500 opportunities however far a client pages.
    const rows = await db.opportunity.findMany({
      where: shared ? {} : { analyses: { some: { decisions: { some: { userId: me } } } } },
      orderBy: { createdAt: 'desc' }, take: 500,
      include: {
        token: { select: { id: true, mint: true, symbol: true, name: true, metrics: { orderBy: { at: 'desc' }, take: 1 } } },
        narrative: { select: { name: true, slug: true, stage: true } },
        analyses: { where: shared ? {} : { decisions: { some: { userId: me } } }, orderBy: { createdAt: 'desc' }, take: 1, include: { decisions: { where: shared ? { OR: [{ userId: null }, { userId: me }] } : { userId: me }, orderBy: { createdAt: 'desc' }, take: 1 } } },
      },
    });
    const seen = new Set<string>();
    const latest = rows.filter((r) => (seen.has(r.tokenId) ? false : (seen.add(r.tokenId), true)));
    latest.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const rest = after ? latest.filter((o) => o.score < after[0] || (o.score === after[0] && o.id > after[1])) : latest;
    const page = rest.slice(0, q.data.limit);
    const lastRow = page[page.length - 1];
    const images=await marketTokenImages(db,page.map(o=>o.token));
    const safety=await radarSafetyViews(db,page.map(o=>o.token),now());
    const latestEvidence=await latestEvidenceViews(db,page.map(o=>o.token),now());
    const smartMoney=await opportunitySmartMoneyViews(db,page.map(o=>o.token.id),now());
    // Scheduled AI analysis enforces a 6h per-token cooldown; when a newer Opportunity row is
    // created for the same token during cooldown, surface that token's recent recorded decision
    // instead of showing "No recorded analysis".
    const missingTokenIds = page.filter((o) => !o.analyses[0]?.decisions[0]).map((o) => o.token.id);
    const tokenDecision = new Map<string, { action: string; confidence: number }>();
    if (missingTokenIds.length > 0) {
      const recentAnalyses = await db.agentAnalysis.findMany({
        where: {
          opportunity: { tokenId: { in: missingTokenIds } },
          createdAt: { gte: new Date(now().getTime() - 6 * 3_600_000) },
          ...(shared ? {} : { decisions: { some: { userId: me } } }),
        },
        orderBy: { createdAt: 'desc' },
        select: {
          opportunity: { select: { tokenId: true } },
          decisions: {
            where: shared ? { OR: [{ userId: null }, { userId: me }] } : { userId: me },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { action: true, confidence: true },
          },
        },
      });
      for (const a of recentAnalyses) {
        const tid = a.opportunity.tokenId;
        const dec = a.decisions[0];
        if (dec && !tokenDecision.has(tid)) tokenDecision.set(tid, { action: dec.action, confidence: dec.confidence });
      }
    }
    return {
      nextCursor: rest.length > q.data.limit && lastRow ? encodeCursor([lastRow.score, lastRow.id]) : null,
      items: page.map((o) => {
        const m = o.token.metrics[0];
        const d = o.analyses[0]?.decisions[0] ?? tokenDecision.get(o.token.id) ?? null;
        return {
          id: o.id, createdAt: o.createdAt, score: o.score,
          scores: { narrative: o.narrativeScore, smartMoney: o.smartMoneyScore, liquidity: o.liquidityScore, momentum: o.momentumScore, og: o.ogScore, risk: o.riskScore },
          attentionGrowth: o.attentionGrowth, priceGrowth: o.priceGrowth,
          radarSafety:safety.get(o.token.id),
          latestEvidence:latestEvidence.get(o.token.id),
          smartMoney:smartMoney.get(o.token.id)??null,
          token: { mint: o.token.mint, symbol: o.token.symbol, name: o.token.name, imageUrl:images.get(o.token.id)??null, priceUsd: n(m?.priceUsd), marketCapUsd: n(m?.marketCapUsd), liquidityUsd: n(m?.liquidityUsd) },
          narrative: o.narrative, decision: d ? { action: d.action, confidence: d.confidence } : null,
        };
      }),
    };
  });

  // The explainable view: why the AI decided what it did, with the bull, bear and risk arguments and the rules that limited it.
  app.get('/v1/opportunities/:id/analysis', opts, async (req, reply) => {
    const { id } = req.params as { id: string };
    const me = req.userId!;
    const recentSince = new Date(now().getTime() - 6 * 3_600_000);
    const own = await db.agentAnalysis.findFirst({ where: { opportunityId: id, decisions: { some: { userId: me } } }, orderBy: { createdAt: 'desc' }, include: { decisions: { where: { userId: me }, orderBy: { createdAt: 'desc' }, take: 1 } } });
    if (!own) { await requireFeature(db, 'research.analysis', now)(req, reply); if (reply.sent) return; }
    let a = own ?? await db.agentAnalysis.findFirst({
      where: { opportunityId: id }, orderBy: { createdAt: 'desc' },
      include: { decisions: { where: { OR: [{ userId: null }, { userId: me }] }, orderBy: [{ userId: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], take: 1 } },
    });
    if (!a || !a.decisions[0]) {
      const opp = await db.opportunity.findUnique({ where: { id }, select: { tokenId: true } });
      if (opp) {
        a = await db.agentAnalysis.findFirst({
          where: { opportunity: { tokenId: opp.tokenId }, createdAt: { gte: recentSince } },
          orderBy: { createdAt: 'desc' },
          include: { decisions: { where: { OR: [{ userId: null }, { userId: me }] }, orderBy: [{ userId: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], take: 1 } },
        });
      }
    }
    const d = a?.decisions[0];
    if (!a || !d) return reply.code(404).send({ error: 'NOT_FOUND' });
    const p = d.payload as { decision: Record<string, unknown>; guardrails: string[]; judge: unknown };
    return {
      opportunityId: id, analyzedAt: a.createdAt, model: a.model,
      fast: a.fastClassification ? { classification: a.fastClassification, score: a.fastScore } : null,
      bull: a.bullCase, bear: a.bearCase, risk: a.riskCase, judge: p.judge ?? null,
      decision: p.decision, guardrails: p.guardrails,
    };
  });

  // The list, text search and the screener share one route. Without screener filters or a sort it is the simple alphabetical
  // list; with them it filters and sorts on each token's latest readings (see screener.ts).
  app.get('/v1/tokens', opts, async (req, reply) => {
    const q = ScreenerQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ ...bad, fields: [...new Set(q.error.issues.map((i) => i.path.join('.')))] });
    const feature = isScreenerRequest(q.data) ? 'research.screener' : 'research.tokens';
    await requireFeature(db, feature, now)(req, reply); if (reply.sent) return;
    q.data.limit = Math.min(q.data.limit, Number((req.query as { limit?: number }).limit ?? q.data.limit));
    if (isScreenerRequest(q.data)||q.data.verifiedOnly==='true') {
      const r = await runScreener(db, q.data, now());
      if (!r) return reply.code(400).send(bad);
      const evidence=await marketEvidence(db,r.rows.map(t=>t.id));
      return {
        items: r.rows.map((t) => ({
          mint: t.mint, symbol: t.symbol, name: t.name, blacklisted: t.blacklisted, createdOnChainAt: t.createdOnChainAt,
          imageUrl: marketTokenImage(evidence.get(t.id),t.mint),
          priceUsd: n(t.priceUsd as never), marketCapUsd: n(t.marketCapUsd as never), liquidityUsd: n(t.liquidityUsd as never), volume24hUsd: n(t.volume24hUsd as never),
          holders: t.holders, top10Pct: t.top10Pct, riskScore: t.riskScore, ogScore: t.ogScore,
          observation:observation(evidence.get(t.id),t.metricId??undefined,now()),
        })),
        nextCursor: r.nextCursor,
      };
    }
    const term = q.data.q ? likeEscape(q.data.q) : undefined;
    const cursor = q.data.cursor;
    if (cursor && (!IdCursor.safeParse(cursor).success || !(await db.token.count({ where: { id: cursor } })))) return reply.code(400).send(bad);
    const rows = await db.token.findMany({
      where: { AND: [visibleTokenWhere(now()), ...(term ? [{ OR: [{ symbol: { contains: term, mode: 'insensitive' as const } }, { name: { contains: term, mode: 'insensitive' as const } }, { mint: { startsWith: term } }] }] : [])] },
      take: q.data.limit + 1, orderBy: [{ symbol: 'asc' }, { id: 'asc' }], ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { metrics: { orderBy: { at: 'desc' }, take: 1 } },
    });
    const page = rows.slice(0, q.data.limit);
    const images = await marketEvidence(db,page.map(t=>t.id));
    return {
      items: page.map((t) => ({ mint: t.mint, symbol: t.symbol, name: t.name, imageUrl: marketTokenImage(images.get(t.id),t.mint), priceUsd: n(t.metrics[0]?.priceUsd), marketCapUsd: n(t.metrics[0]?.marketCapUsd), liquidityUsd: n(t.metrics[0]?.liquidityUsd) })),
      nextCursor: rows.length > q.data.limit ? page[page.length - 1]!.id : null,
    };
  });

  app.get('/v1/tokens/:mint/history', opts, async (req, reply) => {
    const params = z.object({ mint: z.string().min(1).max(80) }).safeParse(req.params);
    const query = z.object({ window: z.enum(['1h', '24h', '7d']).default('24h') }).safeParse(req.query);
    if (!params.success || !query.success) return reply.code(400).send(bad);
    await requireFeature(db, 'research.tokens', now)(req, reply); if (reply.sent) return;
    const token = await db.token.findUnique({ where: { mint: params.data.mint }, select: { id: true } });
    if (!token) return reply.code(404).send({ error: 'NOT_FOUND' });
    return tokenHistory(db, token.id, query.data.window, now());
  });

  app.get('/v1/tokens/:mint', opts, async (req, reply) => {
    const { mint } = req.params as { mint: string };
    const t = await db.token.findUnique({
      where: { mint },
      include: {
        metrics: { orderBy: { at: 'desc' }, take: 1 }, holders: { orderBy: { at: 'desc' }, take: 1 }, risk: { orderBy: { at: 'desc' }, take: 1 },
        consensus: { orderBy: { at: 'desc' }, take: 1 }, narratives: { include: { narrative: { select: { name: true, slug: true, stage: true } } } },
      },
    });
    if (!t) return reply.code(404).send({ error: 'NOT_FOUND' });
    const at=now(),m = t.metrics[0],latestMetricAt=m?.at??null,marketStatus=tokenMarketStatus(t,latestMetricAt,at);
    const c = t.consensus[0];
    const evidence=await marketEvidence(db,[t.id]);
    const images=await marketTokenImages(db,[t]);
    const developerHolding=await db.systemSetting.findUnique({where:{key:`research.developerHolding.${t.id}`}});
    const safety=await radarSafetyViews(db,[t],at);
    const latestEvidence=await latestEvidenceViews(db,[t],at);
    const holderObservation=latestEvidence.get(t.id)?.holders;
    let smartMoneyActivity: {
      windowHours: number; activeWallets: number; netFlowSol: number;
      wallets: { address: string; label: string | null; score: number | null; style: string | null; buys: number; sells: number; netSol: number; lastAt: Date }[];
    } | null = null;
    if (typeof db.walletTrade?.findMany === 'function') {
      const recentTrades = await db.walletTrade.findMany({
        where: { tokenId: t.id, at: { gte: new Date(+at - 24 * 3_600_000), lte: at }, wallet: { active: true, researchReview: { not: 'REJECTED' } } },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        take: 250,
        select: { walletId: true, side: true, amountSol: true, at: true, wallet: { select: { address: true, label: true, profile: { select: { score: true, style: true } } } } },
      });
      const wIds = [...new Set(recentTrades.map((r) => r.walletId))];
      const intelSettings = wIds.length && typeof db.systemSetting?.findMany === 'function'
        ? await db.systemSetting.findMany({ where: { key: { in: wIds.map((id) => `wallet.intelligence.${id}`) } }, select: { key: true, value: true } })
        : [];
      const automatedIds = new Set<string>();
      for (const s of intelSettings) {
        const v = s.value as { automation?: { automated?: unknown } } | null;
        if (v?.automation?.automated === true) automatedIds.add(s.key.slice('wallet.intelligence.'.length));
      }
      const byWallet = new Map<string, { address: string; label: string | null; score: number | null; style: string | null; buys: number; sells: number; buySol: number; sellSol: number; lastAt: Date }>();
      for (const tr of recentTrades) {
        if (automatedIds.has(tr.walletId)) continue;
        const cur = byWallet.get(tr.walletId) ?? { address: tr.wallet.address, label: tr.wallet.label, score: tr.wallet.profile?.score ?? null, style: tr.wallet.profile?.style ?? null, buys: 0, sells: 0, buySol: 0, sellSol: 0, lastAt: tr.at };
        const sol = n(tr.amountSol) ?? 0;
        if (tr.side === 'BUY') { cur.buys++; cur.buySol += sol; } else { cur.sells++; cur.sellSol += sol; }
        if (tr.at > cur.lastAt) cur.lastAt = tr.at;
        byWallet.set(tr.walletId, cur);
      }
      const wallets = [...byWallet.values()]
        .map((w) => ({ address: w.address, label: w.label, score: w.score, style: w.style, buys: w.buys, sells: w.sells, netSol: Math.round((w.buySol - w.sellSol) * 1e6) / 1e6, lastAt: w.lastAt }))
        .sort((a, b) => Math.abs(b.netSol) - Math.abs(a.netSol) || b.lastAt.getTime() - a.lastAt.getTime());
      smartMoneyActivity = {
        windowHours: 24,
        activeWallets: wallets.length,
        netFlowSol: Math.round(wallets.reduce((sum, w) => sum + w.netSol, 0) * 1e6) / 1e6,
        wallets: wallets.slice(0, 10),
      };
    }
    const targetObs=observation(evidence.get(t.id),m?.id,at);
    let cloneShield = null;
    if (typeof db.token?.findMany === 'function') {
      const rivalTokens = await db.token.findMany({
        where: { blacklisted: false, mint: { not: t.mint }, symbol: { equals: t.symbol, mode: 'insensitive' } },
        take: 20,
        select: { id: true, mint: true, symbol: true, name: true, metrics: { orderBy: { at: 'desc' }, take: 1, select: { id: true, liquidityUsd: true } } },
      });
      if (rivalTokens.length) {
        const rivalEvidence = await marketEvidence(db, rivalTokens.map((r) => r.id));
        cloneShield = evaluateCloneShield(
          { mint: t.mint, symbol: t.symbol, name: t.name, liquidityUsd: n(m?.liquidityUsd) ?? 0, pairCreatedAt: targetObs?.pairCreatedAt ?? null, dexId: targetObs?.dexId ?? null },
          rivalTokens.map((r) => {
            const rm = r.metrics[0];
            const ro = observation(rivalEvidence.get(r.id), rm?.id, at);
            return { mint: r.mint, symbol: r.symbol, name: r.name, liquidityUsd: n(rm?.liquidityUsd) ?? 0, pairCreatedAt: ro?.pairCreatedAt ?? null, dexId: ro?.dexId ?? null };
          }),
          at,
        );
      } else {
        cloneShield = evaluateCloneShield(
          { mint: t.mint, symbol: t.symbol, name: t.name, liquidityUsd: n(m?.liquidityUsd) ?? 0, pairCreatedAt: targetObs?.pairCreatedAt ?? null, dexId: targetObs?.dexId ?? null },
          [],
          at,
        );
      }
    }
    return {
      mint: t.mint, symbol: t.symbol, name: t.name, blacklisted: t.blacklisted, createdOnChainAt: t.createdOnChainAt,
      marketStatus,lastMarketAt:latestMetricAt?.toISOString()??null,
      imageUrl: images.get(t.id) ?? null,
      radarSafety:safety.get(t.id),
      latestEvidence:latestEvidence.get(t.id),
      observation:targetObs,
      cloneShield,
      developerHolding:developerHolding?.value??null,
      smartMoneyActivity,
      metrics: m ? { priceUsd: n(m.priceUsd), marketCapUsd: n(m.marketCapUsd), liquidityUsd: n(m.liquidityUsd), volume24hUsd: n(m.volume24hUsd), at: m.at } : null,
      holders: holderObservation?.data && holderObservation.at && ['FRESH','STALE'].includes(holderObservation.state)
        ? { ...holderObservation.data, at: holderObservation.at } : null, risk: t.risk[0] ?? null,
      consensus: c ? { score: c.score, walletCount: c.walletCount, independentEntities: c.independentEntities, leaderCount: c.leaderCount, netFlowSol: n(c.netFlowSol), timingConcentration: c.timingConcentration } : null,
      narratives: t.narratives.map((r) => ({ ...r.narrative, relation: r.relation, ogScore: r.ogScore })),
    };
  });

  app.post('/v1/tokens/:mint/refresh', { ...opts, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const params = z.object({ mint: z.string().min(1).max(80) }).safeParse(req.params);
    if (!params.success || !isSolanaAddress(params.data.mint)) return reply.code(400).send(bad);
    await requireFeature(db, 'research.tokens', now)(req, reply); if (reply.sent) return;
    const quotes = deps.marketQuotes;
    if (!quotes) return reply.code(503).send({ error: 'MARKET_QUOTES_UNAVAILABLE' });
    const token = await db.token.findUnique({ where: { mint: params.data.mint }, select: { id: true, mint: true, blacklisted: true } });
    if (!token || token.blacklisted) return reply.code(404).send({ error: 'NOT_FOUND' });
    const at = now();
    const latest = await db.tokenMetric.findFirst({ where: { tokenId: token.id }, orderBy: { at: 'desc' }, select: { at: true } });
    if (latest && latest.at <= at && at.getTime() - latest.at.getTime() < 30_000) {
      await db.token.update({ where: { id: token.id }, data: { marketPriorityUntil: new Date(at.getTime() + REFRESH_PRIORITY_MS), marketQuoteFailures: 0, marketQuarantineUntil: null } });
      return { ok: true, reused: true, at: latest.at.toISOString() };
    }
    let read;
    try {
      read = quotes.getSnapshotsWithDiagnostics
        ? await quotes.getSnapshotsWithDiagnostics([token.mint])
        : { snapshots: await quotes.getSnapshots([token.mint]), omissions: new Map<string, never>() };
    } catch {
      return reply.code(503).send({ error: 'MARKET_QUOTES_UNAVAILABLE' });
    }
    const snapshot = read.snapshots.get(token.mint);
    if (!snapshot || snapshot.mint !== token.mint || !Number.isFinite(snapshot.priceUsd) || snapshot.priceUsd <= 0 || !snapshot.pairAddress) {
      return reply.code(422).send({ error: 'MARKET_SNAPSHOT_UNAVAILABLE', reason: read.omissions.get(token.mint) ?? 'UNSPECIFIED' });
    }
    await db.$transaction(async (tx) => {
      const metric = await tx.tokenMetric.create({ data: { tokenId: token.id, priceUsd: snapshot.priceUsd, marketCapUsd: snapshot.marketCapUsd, liquidityUsd: snapshot.liquidityUsd, volume24hUsd: snapshot.volume24hUsd, at } });
      const value = { mint: snapshot.mint, imageUrl: tokenImageUrl(snapshot.imageUrl), metricId: metric.id, at: at.toISOString(), source: quotes.name, marketCapIsFdv: snapshot.marketCapIsFdv, priceChange1hPct: snapshot.priceChange1hPct, pairAddress: snapshot.pairAddress, dexId: snapshot.dexId, pairCreatedAt: snapshot.pairCreatedAt?.toISOString() ?? null };
      const key = `research.market.${token.id}`;
      await tx.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await tx.systemSetting.create({ data: { key: `research.marketMetric.${metric.id}`, value } });
      await tx.token.update({ where: { id: token.id }, data: { marketPriorityUntil: new Date(at.getTime() + REFRESH_PRIORITY_MS), marketQuoteFailures: 0, marketQuarantineUntil: null } });
    });
    return { ok: true, reused: false, at: at.toISOString() };
  });

  app.get('/v1/smart-money/wallets', opts, async (req, reply) => {
    const q = Paging.extend({
      q:z.string().trim().min(1).max(64).optional(),
      source:z.enum(['MANUAL','IMPORT','DISCOVERED']).optional(),
      style:z.enum(['EARLY_MOMENTUM','MEME_EARLY','SWING','SCALPER','ROTATION','LONG_HOLD','NARRATIVE_LEADER','FOLLOWER','UNKNOWN']).optional(),
      excludeAutomated:z.enum(['true','false']).default('false'),
      sort:z.enum(['recent','score']).default('recent'),
    }).safeParse(req.query);
    if (!q.success) return reply.code(400).send(bad);
    if (q.data.cursor && !(await db.trackedWallet.count({ where: { id: q.data.cursor, active: true } }))) return reply.code(400).send(bad);
    const term=q.data.q?likeEscape(q.data.q):undefined;
    const scoreIds=q.data.sort==='score'?await walletScorePage(db,{...q.data,term}):null;
    const walletWhere = {
      active: true,
      ...(q.data.source?{source:q.data.source}:{}),
      ...(q.data.style?{profile:{is:{style:q.data.style}}}:{}),
      ...(term?{OR:[{address:{startsWith:term}},{label:{contains:term,mode:'insensitive' as const}}]}:{}),
    };
    const scanTake = q.data.excludeAutomated === 'true' ? Math.min(200, q.data.limit * 4) : q.data.limit + 1;
    // Defer heavy trade aggregates until after excludeAutomated filtering and page slicing.
    // Running per-wallet trade count + latest-trade subqueries across 120-200 wallets timed out in production.
    const rows = await db.trackedWallet.findMany({
      where: { ...walletWhere,...(scoreIds?{id:{in:scoreIds}}:{}) }, orderBy: [{createdAt:'desc'},{id:'asc'}], take: scanTake,
      ...(!scoreIds&&q.data.cursor ? { cursor: { id: q.data.cursor }, skip: 1 } : {}),
      include: { profile: true, metrics: { where: { window: '30D' }, orderBy: { computedAt: 'desc' }, take: 1 }, cluster: { select: { id: true, confidence: true } } },
    });
    if(scoreIds)rows.sort((a,b)=>scoreIds.indexOf(a.id)-scoreIds.indexOf(b.id));
    const allIntel = await db.systemSetting.findMany({where:{key:{in:rows.map(w=>`wallet.intelligence.${w.id}`)}}});
    const progressByKey = new Map(allIntel.map(row=>[row.key,row.value]));
    const filteredRows = q.data.excludeAutomated === 'true'
      ? rows.filter(w => (progressByKey.get(`wallet.intelligence.${w.id}`) as { automation?: { automated?: unknown } } | null)?.automation?.automated !== true)
      : rows;
    const page = filteredRows.slice(0, q.data.limit);
    const pageIds = page.map(w => w.id);
    const [qualifications, totalWallets, withProfileCount, tradeStats] = await Promise.all([
      walletQualifications(db,page,now()),
      db.trackedWallet.count({ where: walletWhere }),
      db.trackedWallet.count({ where: { ...walletWhere, profile: { isNot: null } } }),
      pageIds.length && typeof db.$queryRaw === 'function'
        ? db.$queryRaw<{ walletId: string; lastTradeAt: Date | null; observedTrades: number }[]>(Prisma.sql`
            SELECT "walletId", MAX("at") AS "lastTradeAt", COUNT(*)::int AS "observedTrades"
            FROM "WalletTrade"
            WHERE "walletId" IN (${Prisma.join(pageIds)})
            GROUP BY "walletId"
          `)
        : Promise.resolve([]),
    ]);
    const tradeStatsByWallet = new Map(tradeStats.map(s => [s.walletId, s]));
    return {
      nextCursor: filteredRows.length > q.data.limit ? page[page.length - 1]!.id : null,
      summary: { total: totalWallets, withProfile: withProfileCount, awaitingProfile: Math.max(0, totalWallets - withProfileCount) },
      items: page.map((w) => {
        const stats = tradeStatsByWallet.get(w.id);
        return {
          address: w.address, label: w.label, score: w.profile?.score??null, leaderScore: w.profile?.leaderScore??null, style: w.profile?.style??null,
          researchReview: w.researchReview, qualification: qualifications.get(w.id),
          source:w.source,profileAt:w.profile?.updatedAt??null,metricsAt:w.metrics[0]?.computedAt??null,evidenceStatus:'UNVERIFIED',trackedSince:w.createdAt,lastTradeAt:stats?.lastTradeAt??null,observedTrades:stats?.observedTrades??0,intelligence:progressByKey.get(`wallet.intelligence.${w.id}`)??null,
          medianHoldSeconds: w.profile?.medianHoldSeconds??null, bestPattern: w.profile?.bestPattern??null, weakPattern: w.profile?.weakPattern??null,
          winRate: w.metrics[0]?.winRate ?? null, pnl30dSol: n(w.metrics[0]?.pnlSol), closedTrades: w.metrics[0]?.closedTrades ?? null, avgRoi: w.metrics[0]?.avgRoi ?? null,
          // Cluster links are inferred, so confidence is always returned with them.
          cluster: w.cluster,
        };
      }),
    };
  });

  app.get('/v1/positions', opts, async (req) => {
    const rows = await db.position.findMany({
      where: { userId: req.userId!, status: 'OPEN' }, orderBy: { openedAt: 'desc' },
      include: { token: { select: { id: true, mint: true, symbol: true, name: true, metrics: { orderBy: { at: 'desc' }, take: 1 } } }, evaluations: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    const images=await marketTokenImages(db,rows.map(p=>p.token));
    return {
      items: rows.map((p) => {
        const ev = p.evaluations[0];
        const entry = n(p.entryPriceUsd)!;
        const current = n(p.token.metrics[0]?.priceUsd);
        return { id: p.id, mode: p.mode, simulated:p.simulated, paperCloseEligible:p.simulated&&p.mode==='PAPER'&&p.baseUnits!=null&&p.baseUnits.gt(0), openedAt: p.openedAt, sizeSol: n(p.sizeSol), entryPriceUsd: entry, currentPriceUsd: current,
          pnlPct: current != null && entry > 0 ? (current / entry - 1) * 100 : null, entryContext: p.entryContext, token: { mint: p.token.mint, symbol: p.token.symbol, name:p.token.name, imageUrl:images.get(p.token.id)??null },
          // The monitor's latest reading. A recommendation from fixed rules, not an order. Null until the monitor has looked.
          evaluation: ev ? { action: ev.action, fractionPct: ev.fractionPct, signals: ev.signals, unavailable: ev.unavailable, blind: ev.blind, pnlPct: ev.pnlPct, at: ev.createdAt } : null };
      }),
    };
  });

  app.get('/v1/trades', opts, async (req, reply) => {
    const q = Paging.safeParse(req.query);
    if (!q.success) return reply.code(400).send(bad);
    const rows = await db.trade.findMany({
      where: { userId: req.userId! }, orderBy: [{ executedAt: 'desc' }, { id: 'desc' }], take: q.data.limit + 1,
      ...(q.data.cursor ? { cursor: { id: q.data.cursor }, skip: 1 } : {}),
      include: { order: { select: { sizeSol: true, token: { select: { id: true, mint: true, symbol: true, name: true } } } } },
    });
    const page = rows.slice(0, q.data.limit);
    const images=await marketTokenImages(db,page.map(t=>t.order.token));
    return {
      items: page.map((t) => ({ id: t.id, executedAt: t.executedAt, side: t.side, mode: t.mode, simulated:t.simulated, reason: t.reason, sizeSol: n(t.order.sizeSol), expectedPriceUsd: n(t.expectedPriceUsd), actualPriceUsd: n(t.actualPriceUsd), slippageBps: t.slippageBps, signature: t.signature, token: {mint:t.order.token.mint,symbol:t.order.token.symbol,name:t.order.token.name,imageUrl:images.get(t.order.token.id)??null} })),
      nextCursor: rows.length > q.data.limit ? page[page.length - 1]!.id : null,
    };
  });
}
import { walletQualifications } from '@narra/worker-pipeline';
