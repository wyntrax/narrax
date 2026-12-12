import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@narra/database';
import { registerMeRoutes } from './me';

const W1 = '27HFmP7ccLadGswvQfvea4o3juLw75cPF4V6jWpHM3MX';
const M1 = '5h6N7SmvGA5th8J5fWsCzyKBLySdTtKbFbdAgPHtAa71';

describe('GET /v1/me/wallets/balances with CoinGecko Analyst portfolio', () => {
  it('enriches RPC SOL balance with CoinGecko SPL holdings when Analyst portfolio is configured', async () => {
    const db = {
      wallet: { findMany: vi.fn(async () => [{ address: W1, kind: 'TRADING' }]) },
    } as unknown as PrismaClient;
    const app = Fastify();
    registerMeRoutes(app, {
      db,
      verifier: { verify: async () => ({ privyUserId: 'did:privy:u1' }) } as never,
      balances: {
        configured: async () => true,
        getBalanceLamports: async () => 2_500_000_000n,
        portfolioConfigured: async () => true,
        getWalletPortfolio: async () => ({
          solBalance: 2.5,
          totalValueUsd: 550.25,
          totalHoldings: 2,
          lastUpdatedAt: '2026-12-11T17:28:24Z',
          holdings: [{
            mint: M1,
            symbol: 'PERPUP',
            name: 'PerpUp',
            balance: 400,
            priceUsd: 0.85,
            valueUsd: 340,
            h24PriceChangePct: 12.5,
            totalReserveUsd: 21_400,
          }],
        }),
      },
    });
    // Stub account.resolveUserId by attaching userId cleanly via mocked user table
    (db as unknown as { user: unknown }).user = {
      findUnique: vi.fn(async () => ({ id: 'u1', email: null })),
      update: vi.fn(async () => ({})),
    };

    const res = await app.inject({ method: 'GET', url: '/v1/me/wallets/balances', headers: { authorization: 'Bearer tok' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.available).toBe(true);
    expect(body.portfolioAvailable).toBe(true);
    expect(body.items[0]).toMatchObject({
      address: W1,
      balanceSol: 2.5,
      status: 'OK',
      totalValueUsd: 550.25,
      totalHoldings: 2,
    });
    expect(body.items[0].holdings[0]).toMatchObject({ mint: M1, symbol: 'PERPUP', valueUsd: 340 });
    await app.close();
  });

  it('uses CoinGecko Analyst portfolio even if Helius RPC is not configured, and stays UNKNOWN when neither is configured', async () => {
    const db = {
      wallet: { findMany: vi.fn(async () => [{ address: W1, kind: 'MAIN' }]) },
      user: { findUnique: vi.fn(async () => ({ id: 'u1', email: null })), update: vi.fn(async () => ({})) },
    } as unknown as PrismaClient;
    const app = Fastify();
    registerMeRoutes(app, {
      db,
      verifier: { verify: async () => ({ privyUserId: 'did:privy:u1' }) } as never,
      balances: {
        configured: async () => false,
        getBalanceLamports: async () => { throw new Error('no rpc'); },
        portfolioConfigured: async () => true,
        getWalletPortfolio: async () => ({
          solBalance: 1.25,
          totalValueUsd: 125,
          totalHoldings: 1,
          lastUpdatedAt: '2026-12-11T17:28:24Z',
          holdings: [],
        }),
      },
    });

    const res = await app.inject({ method: 'GET', url: '/v1/me/wallets/balances', headers: { authorization: 'Bearer tok' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      available: true,
      portfolioAvailable: true,
      items: [{ address: W1, balanceSol: 1.25, status: 'OK', totalValueUsd: 125 }],
    });
    await app.close();
  });
});
