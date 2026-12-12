import { describe, expect, it } from 'vitest';
import { CoinGeckoWalletSource, MarketDataError, RateLimiter, WSOL_MINT } from './index';

const W = '27HFmP7ccLadGswvQfvea4o3juLw75cPF4V6jWpHM3MX';
const fast = { apiKey: 'cg-test-key', limiter: new RateLimiter(0) };

describe('CoinGeckoWalletSource', () => {
  it('requires a non-empty Analyst/Pro API key', () => {
    expect(() => new CoinGeckoWalletSource({ apiKey: '  ' })).toThrow(/API key is required/);
  });

  it('parses Solana wallet balances and forwards x-cg-pro-api-key header', async () => {
    let seenUrl = '';
    let seenKey = '';
    const src = new CoinGeckoWalletSource({
      ...fast,
      baseUrl: 'https://pro-api.coingecko.com',
      fetch: (async (url: string | URL, init?: RequestInit) => {
        seenUrl = String(url);
        seenKey = String((init?.headers as Record<string, string>)['x-cg-pro-api-key']);
        return new Response(JSON.stringify({
          data: {
            id: W,
            type: 'wallet_balance',
            attributes: {
              wallet_address: W,
              total_value_usd: '2244.08',
              total_holdings: 2,
              networks: [{ network: 'solana', value_usd: '2244.08', holdings: 2, last_updated_at: '2026-12-11T17:28:24Z' }],
              balances: [
                {
                  network: 'solana', address: '11111111111111111111111111111111', token_type: 'native',
                  name: 'Solana', symbol: 'SOL', decimals: 9, coingecko_coin_id: 'solana',
                  balance_raw: '28728284693', balance: '28.728284693', price_usd: '56.43', value_usd: '1621.16',
                  h24_price_change_percentage: '-4.6', total_reserve_in_usd: '15655354000',
                },
                {
                  network: 'solana', address: '5h6N7SmvGA5th8J5fWsCzyKBLySdTtKbFbdAgPHtAa71', token_type: 'spl',
                  name: 'PerpUp', symbol: 'PERPUP', decimals: 6, coingecko_coin_id: null,
                  balance_raw: '492305241', balance: '492.305241', price_usd: '0.84', value_usd: '413.76',
                  h24_price_change_percentage: null, total_reserve_in_usd: '21451.4',
                },
                {
                  network: 'ethereum', address: '0xabc', token_type: 'erc20',
                  balance: '1', price_usd: '1', value_usd: '1',
                },
              ],
            },
          },
        }), { status: 200 });
      }) as typeof fetch,
    });

    const snap = await src.getWalletBalances(W);
    expect(seenUrl).toBe(`https://pro-api.coingecko.com/api/v3/onchain/wallets/${W}/balances?networks=solana`);
    expect(seenKey).toBe('cg-test-key');
    expect(snap).toMatchObject({
      walletAddress: W,
      totalValueUsd: 2244.08,
      totalHoldings: 2,
      lastUpdatedAt: '2026-12-11T17:28:24Z',
    });
    expect(snap!.balances).toHaveLength(2);
    expect(snap!.balances[0]).toMatchObject({ tokenType: 'native', symbol: 'SOL', balance: 28.728284693, valueUsd: 1621.16 });
    expect(snap!.balances[1]).toMatchObject({ tokenType: 'spl', symbol: 'PERPUP', totalReserveUsd: 21451.4, h24PriceChangePct: null });
  });

  it('parses Solana wallet PnL and token stats', async () => {
    const src = new CoinGeckoWalletSource({
      ...fast,
      fetch: (async () => new Response(JSON.stringify({
        data: {
          id: W,
          type: 'wallet_pnl',
          attributes: {
            wallet_address: W,
            total_realized_pnl_usd: '146126.45',
            total_unrealized_pnl_usd: '-51293.04',
            total_tokens: 12,
            networks: [{ network: 'solana', realized_pnl_usd: '146126.45', unrealized_pnl_usd: '-51293.04', tokens: 12 }],
            token_stats: [
              {
                network: 'solana', address: 'Mint111', name: 'Token One', symbol: 'T1', decimals: 6,
                realized_pnl_usd: '120.5', unrealized_pnl_usd: null,
                average_buy_price_usd: '0.01', average_sell_price_usd: '0.02',
                total_buy_count: 2, total_sell_count: 1,
                total_buy_token_amount: '1000', total_sell_token_amount: '1000',
                total_buy_usd: '10', total_sell_usd: '20',
              },
            ],
          },
        },
      }), { status: 200 })) as typeof fetch,
    });

    const pnl = await src.getWalletPnl(W);
    expect(pnl).toMatchObject({
      walletAddress: W,
      totalRealizedPnlUsd: 146126.45,
      totalUnrealizedPnlUsd: -51293.04,
      totalTokens: 12,
    });
    expect(pnl!.tokenStats[0]).toMatchObject({ address: 'Mint111', totalBuyCount: 2, totalBuyUsd: 10, totalSellUsd: 20 });
  });

  it('parses cursor-paginated wallet trades and transfers', async () => {
    const calls: string[] = [];
    const src = new CoinGeckoWalletSource({
      ...fast,
      fetch: (async (url: string | URL) => {
        const s = String(url);
        calls.push(s);
        if (s.includes('/trades')) {
          return new Response(JSON.stringify({
            data: [{
              id: 't1',
              type: 'trade',
              attributes: {
                pool_address: 'Pool1', pool_dex: 'pumpswap', block_number: 480286217,
                block_timestamp: '2026-12-11T17:28:38Z', tx_hash: 'Tx1', tx_from_address: W,
                kind: 'buy', from_token_address: WSOL_MINT, to_token_address: 'TokenA',
                from_token_amount: '0.5', to_token_amount: '1000',
                price_from_in_usd: '100', price_to_in_usd: '0.05', volume_in_usd: '50', is_anomalous: false,
              },
            }],
            meta: { next_cursor: 'cur_2' },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          data: [{
            id: 'tr1',
            type: 'transfer',
            attributes: {
              block_number: 480286217, tx_hash: 'Tx2', direction: 'in',
              token_address: 'TokenA', amount_raw: '1000000', amount: '1',
              block_timestamp: '2026-12-11T17:28:38Z', from_address: 'Sender1', to_address: W,
              name: 'Token A', symbol: 'TKA', decimals: 6,
            },
          }],
          meta: { next_cursor: null },
        }), { status: 200 });
      }) as typeof fetch,
    });

    const trades = await src.getWalletTrades(W, 'cur_1');
    expect(calls[0]).toContain('cursor=cur_1');
    expect(trades.nextCursor).toBe('cur_2');
    expect(trades.trades[0]).toMatchObject({ kind: 'buy', fromTokenAmount: 0.5, toTokenAmount: 1000, volumeUsd: 50, isAnomalous: false });

    const transfers = await src.getWalletTransfers(W);
    expect(transfers.nextCursor).toBeNull();
    expect(transfers.transfers[0]).toMatchObject({ direction: 'in', tokenAddress: 'TokenA', amount: 1, fromAddress: 'Sender1', toAddress: W });
  });

  it('returns null/empty on 404 and throws MarketDataError on 429 or malformed envelope', async () => {
    const notFound = new CoinGeckoWalletSource({ ...fast, fetch: (async () => new Response('null', { status: 404 })) as typeof fetch });
    expect(await notFound.getWalletBalances(W)).toBeNull();
    expect(await notFound.getWalletPnl(W)).toBeNull();
    expect(await notFound.getWalletTrades(W)).toEqual({ trades: [], nextCursor: null });

    const rateLimited = new CoinGeckoWalletSource({ ...fast, fetch: (async () => new Response('rate limit', { status: 429 })) as typeof fetch });
    await expect(rateLimited.getWalletPnl(W)).rejects.toThrow(MarketDataError);

    const badShape = new CoinGeckoWalletSource({ ...fast, fetch: (async () => new Response(JSON.stringify({ wrong: true }), { status: 200 })) as typeof fetch });
    await expect(badShape.getWalletBalances(W)).rejects.toThrow(MarketDataError);
  });
});
