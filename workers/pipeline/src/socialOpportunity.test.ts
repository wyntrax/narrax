import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@narra/database';
import { SOCIAL_OPPORTUNITY_REF_CHUNK, socialOpportunityEvidence } from './socialOpportunity';

const NOW = new Date('2026-12-14T10:00:00Z');

describe('socialOpportunityEvidence', () => {
  it('exits early without querying mentions when tokens or narrative posts are empty', async () => {
    const narrativeMentionFindMany = vi.fn().mockResolvedValue([]);
    const tokenMentionFindMany = vi.fn().mockResolvedValue([]);
    const db = {
      narrativeMention: { findMany: narrativeMentionFindMany },
      tokenMention: { findMany: tokenMentionFindMany },
    } as unknown as PrismaClient;

    const emptyTokensResult = await socialOpportunityEvidence(db, 'nar-1', [], NOW);
    expect(emptyTokensResult.size).toBe(0);
    expect(narrativeMentionFindMany).not.toHaveBeenCalled();
    expect(tokenMentionFindMany).not.toHaveBeenCalled();

    const emptyPostsResult = await socialOpportunityEvidence(
      db,
      'nar-1',
      [{ id: 'tok-1', mint: 'mint-1', symbol: 'TOK1' }],
      NOW,
    );
    expect(emptyPostsResult.size).toBe(0);
    expect(narrativeMentionFindMany).toHaveBeenCalledTimes(1);
    expect(tokenMentionFindMany).not.toHaveBeenCalled();
  });

  it('chunks flat refKind IN queries across 4,500 tokens without OR clauses and filters organic evidence', async () => {
    const tokens = Array.from({ length: 4_500 }, (_, i) => ({
      id: `tok-${i}`,
      mint: `mint-${i}`,
      symbol: `SYM${i}`,
    }));

    // 10 organic posts (MIN_ORGANIC_SAMPLE = 10) for mint-0 across 2 platforms, 20m apart, distinct 6-bit blocks.
    const organicMentions = Array.from({ length: 10 }, (_, i) => ({
      refKind: 'MINT',
      ref: 'mint-0',
      platform: i % 2 === 0 ? 'x' : 'telegram',
      externalId: `org-${i}`,
      creatorId: `alice-${i}`,
      creatorAgeDays: 180,
      engagement: 20 + i,
      at: new Date(+NOW - (i + 1) * 20 * 60_000),
      simhash: (0x3fn << BigInt(i * 6)).toString(16).padStart(16, '0'),
      textHash: `org-text-${i}`,
    }));

    // 10 posts for mint-1 from only 2 distinct creators (fails minCreators = 3).
    const fewCreatorMentions = Array.from({ length: 10 }, (_, i) => ({
      refKind: 'MINT',
      ref: 'mint-1',
      platform: i % 2 === 0 ? 'x' : 'telegram',
      externalId: `few-${i}`,
      creatorId: i % 2 === 0 ? 'dup-u1' : 'dup-u2',
      creatorAgeDays: 180,
      engagement: 10,
      at: new Date(+NOW - (i + 1) * 20 * 60_000),
      simhash: (0x3fn << BigInt(i * 6)).toString(16).padStart(16, '0'),
      textHash: `few-text-${i}`,
    }));

    // 10 copy-paste burst posts for mint-2 from new accounts on one platform (manipulationRisk >= 60).
    const copyPasteMentions = Array.from({ length: 10 }, (_, i) => ({
      refKind: 'MINT',
      ref: 'mint-2',
      platform: 'x',
      externalId: `bot-${i}`,
      creatorId: `bot-u-${i}`,
      creatorAgeDays: 2,
      engagement: 1,
      at: NOW,
      simhash: 'aaaaaaaaaaaaaaaa',
      textHash: 'same-copy',
    }));

    const mentions = [...organicMentions, ...fewCreatorMentions, ...copyPasteMentions];
    const posts = mentions.map((m) => ({
      narrativeId: 'nar-1',
      platform: m.platform,
      externalId: m.externalId,
    }));

    const seenWheres: Array<Record<string, unknown>> = [];
    const db = {
      narrativeMention: {
        findMany: vi.fn().mockResolvedValue(posts),
      },
      tokenMention: {
        findMany: vi.fn().mockImplementation(async ({ where }: { where: { refKind: string; ref: { in: string[] }; OR?: unknown } }) => {
          seenWheres.push(where);
          const refSet = new Set(where.ref.in);
          return mentions.filter((m) => m.refKind === where.refKind && refSet.has(m.ref));
        }),
      },
    } as unknown as PrismaClient;

    const result = await socialOpportunityEvidence(db, 'nar-1', tokens, NOW);

    // 4,500 mints -> 3 chunks + 4,500 cashtags -> 3 chunks = 6 flat queries, never compound OR.
    expect(seenWheres).toHaveLength(6);
    for (const where of seenWheres) {
      expect(where.OR).toBeUndefined();
      expect(['MINT', 'CASHTAG']).toContain(where.refKind);
      const inList = (where.ref as { in: string[] }).in;
      expect(inList.length).toBeGreaterThan(0);
      expect(inList.length).toBeLessThanOrEqual(SOCIAL_OPPORTUNITY_REF_CHUNK);
    }

    // Organic tok-0 passes; few-creator tok-1 and copy-paste burst tok-2 are filtered out.
    expect(result.size).toBe(1);
    const organic = result.get('tok-0');
    expect(organic).toEqual({
      accounts: 10,
      posts: 10,
      manipulationRisk: expect.any(Number),
    });
    expect(organic!.manipulationRisk).toBeLessThan(60);
    expect(result.has('tok-1')).toBe(false);
    expect(result.has('tok-2')).toBe(false);
  });
});
