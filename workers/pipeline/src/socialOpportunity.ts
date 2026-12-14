import type { PrismaClient } from '@narra/database';
import { SOCIAL_RULES, computeNarrativeMetrics, groupBuzzByNarrative, type MentionPoint } from '@narra/narrative';
import { resolveUniqueCashtags } from './cashtagLookup';

export const SOCIAL_OPPORTUNITY_REF_CHUNK = 2_000;

/**
 * Fail closed on unknown authors, ambiguous tickers and too-small manipulation samples.
 * Related-token attribution intentionally has a lower bar and is left untouched.
 */
export async function socialOpportunityEvidence(
  db: PrismaClient,
  narrativeId: string,
  tokens: readonly { id: string; mint: string; symbol: string }[],
  now: Date,
) {
  const out = new Map<string, { accounts: number; posts: number; manipulationRisk: number }>();
  if (!tokens.length) return out;

  const since = new Date(+now - SOCIAL_RULES.lookbackHours * 3600000);
  const posts = await db.narrativeMention.findMany({
    where: { narrativeId, at: { gte: since, lte: now } },
    select: { narrativeId: true, platform: true, externalId: true },
    take: SOCIAL_RULES.maxRows,
  });
  if (!posts.length) return out;

  const mints = [...new Set(tokens.map((t) => t.mint).filter(Boolean))];
  const symbols = [...new Set(tokens.map((t) => t.symbol.toUpperCase()).filter(Boolean))];
  const mentions = [] as Awaited<ReturnType<typeof db.tokenMention.findMany>>;

  // Chunk flat refKind + IN filters so Postgres uses btree indexes instead of giant BitmapOr trees.
  for (const [refKind, refs] of [['MINT', mints], ['CASHTAG', symbols]] as const) {
    for (let i = 0; i < refs.length && mentions.length < SOCIAL_RULES.maxRows; i += SOCIAL_OPPORTUNITY_REF_CHUNK) {
      const chunk = refs.slice(i, i + SOCIAL_OPPORTUNITY_REF_CHUNK);
      const batch = await db.tokenMention.findMany({
        where: { at: { gte: since, lte: now }, creatorId: { not: null }, refKind, ref: { in: chunk } },
        take: SOCIAL_RULES.maxRows - mentions.length,
      });
      mentions.push(...batch);
    }
  }

  const groups = groupBuzzByNarrative(posts, mentions, { ...SOCIAL_RULES, minCreators: 0, minMentions: 0 }).get(narrativeId) ?? [];
  const groupsByMint = new Map<string, typeof groups>();
  const groupsByCashtag = new Map<string, typeof groups>();
  for (const g of groups) {
    const target = g.kind === 'MINT' ? groupsByMint : groupsByCashtag;
    const list = target.get(g.ref);
    if (list) list.push(g);
    else target.set(g.ref, [g]);
  }

  const neededSymbols = new Set(symbols);
  const cashtagRefs = groups.filter((g) => g.kind === 'CASHTAG' && neededSymbols.has(g.ref)).map((g) => g.ref);
  const cashtagMatches = cashtagRefs.length
    ? await resolveUniqueCashtags(db, cashtagRefs, new Date(+now - 24 * 3600000))
    : new Map<string, Awaited<ReturnType<typeof resolveUniqueCashtags>> extends Map<string, infer V> ? V : never>();

  for (const t of tokens) {
    const points = new Map<string, MentionPoint>();
    const tokenGroups = [
      ...(groupsByMint.get(t.mint) ?? []),
      ...(groupsByCashtag.get(t.symbol.toUpperCase()) ?? []),
    ];
    for (const g of tokenGroups) {
      if (g.kind === 'CASHTAG') {
        const match = cashtagMatches.get(g.ref.toUpperCase()) ?? null;
        if (!match || match.id !== t.id) continue;
      }
      for (const p of g.points) points.set(`${p.platform}:${p.externalId}`, { ...p, creator: `${p.platform}:${p.creator}` });
    }
    const sample = [...points.values()];
    const accounts = new Set(sample.map((p) => p.creator)).size;
    if (accounts < SOCIAL_RULES.minCreators || sample.length < SOCIAL_RULES.minMentions) continue;
    const metrics = computeNarrativeMetrics(sample, now);
    if (metrics.organicKnown && metrics.manipulationRisk < 60) {
      out.set(t.id, { accounts, posts: sample.length, manipulationRisk: metrics.manipulationRisk });
    }
  }
  return out;
}
