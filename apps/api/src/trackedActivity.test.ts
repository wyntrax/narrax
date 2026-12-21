import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@narra/database';
import { trackedWalletActivity } from './trackedActivity';

describe('trackedWalletActivity', () => {
  it('excludes automated wallets, ranks qualified buyers first, and annotates PnL and qualification', async () => {
    const now = new Date('2026-12-21T00:00:00.000Z');
    const recent = new Date('2026-12-20T23:00:00.000Z');
    const db = {
      walletTrade: {
        findMany: vi.fn().mockResolvedValue([
          {
            tokenId: 'tok-pump',
            side: 'BUY',
            amountSol: '15.2',
            at: recent,
            wallet: { id: 'w-unqual', address: 'UnqualWallet1111111111111111111111111111111', label: null, active: true, researchReview: 'PENDING', profile: null },
          },
          {
            tokenId: 'tok-pump',
            side: 'BUY',
            amountSol: '2.5',
            at: recent,
            wallet: { id: 'w-qual', address: 'QualWallet111111111111111111111111111111111', label: 'Alpha', active: true, researchReview: 'APPROVED', profile: { score: 82 } },
          },
          {
            tokenId: 'tok-pump',
            side: 'BUY',
            amountSol: '99',
            at: recent,
            wallet: { id: 'w-bot', address: 'BotWallet1111111111111111111111111111111111', label: 'Bot', active: true, researchReview: 'PENDING', profile: null },
          },
        ]),
      },
      systemSetting: {
        findMany: vi.fn().mockImplementation(async ({ where }: { where: { key: { in: string[] } } }) => {
          const keys = where.key.in;
          const rows: { key: string; value: unknown }[] = [];
          if (keys.includes('wallet.intelligence.w-bot')) {
            rows.push({ key: 'wallet.intelligence.w-bot', value: { automation: { automated: true } } });
          }
          if (keys.includes('wallet.research.w-unqual')) {
            rows.push({
              key: 'wallet.research.w-unqual',
              value: { score: null, pnlSol: -4.06, closedTrades: 4, closedTokens: 3, observedDays: 6, checkedAt: now.toISOString(), lastTradeAt: recent.toISOString(), medianRoi: 0.01, unmatchedSells: 10 },
            });
          }
          if (keys.includes('wallet.research.w-qual')) {
            rows.push({
              key: 'wallet.research.w-qual',
              value: { score: 82, pnlSol: 24.5, closedTrades: 25, closedTokens: 8, observedDays: 14, checkedAt: now.toISOString(), lastTradeAt: recent.toISOString(), medianRoi: 0.35, unmatchedSells: 0, excessSellUnits: 0 },
            });
          }
          if (keys.includes('wallet.history.w-qual')) {
            rows.push({
              key: 'wallet.history.w-qual',
              value: {
                checkedAt: now.toISOString(),
                coveredFrom: new Date(now.getTime() - 31 * 86_400_000).toISOString(),
                coveredTo: now.toISOString(),
                scanned: 100,
                accepted: 50,
                skipped: 0,
                capped: false,
                windowDays: 30,
              },
            });
          }
          return rows;
        }),
      },
    } as unknown as PrismaClient;

    const result = await trackedWalletActivity(db, ['tok-pump'], now);
    const view = result.get('tok-pump')!;
    expect(view).toBeDefined();
    expect(view.walletCount).toBe(2);
    expect(view.netFlowSol).toBe(17.7);
    expect(view.wallets.map((w) => w.address)).toEqual([
      'QualWallet111111111111111111111111111111111',
      'UnqualWallet1111111111111111111111111111111',
    ]);
    expect(view.wallets[1]).toMatchObject({ qualified: false, pnlSol: -4.06, netSol: 15.2 });
    expect(view.wallets[0]).toMatchObject({ qualified: true, pnlSol: 24.5, netSol: 2.5 });
    expect(view.qualifiedCount).toBe(1);
  });

  it('returns an empty map when there are no token ids', async () => {
    const db = { walletTrade: { findMany: vi.fn() } } as unknown as PrismaClient;
    expect((await trackedWalletActivity(db, [], new Date())).size).toBe(0);
    expect(db.walletTrade.findMany).not.toHaveBeenCalled();
  });
});
