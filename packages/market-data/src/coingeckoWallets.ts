import { z } from 'zod';
import { getJson, toNumber, type HttpOptions } from './http';
import { RateLimiter } from './limiter';
import { GECKO_PRO_BASE_URL, GECKO_PRO_MIN_INTERVAL_MS } from './geckoterminal';
import { MarketDataError } from './types';

const NumLike = z.union([z.string(), z.number()]);

const BalanceEntrySchema = z.object({
  network: z.string(),
  address: z.string(),
  token_type: z.enum(['native', 'spl']).or(z.string()),
  name: z.string().nullish(),
  symbol: z.string().nullish(),
  decimals: z.number().int().nonnegative().nullish(),
  coingecko_coin_id: z.string().nullish(),
  balance_raw: z.string().nullish(),
  balance: NumLike,
  price_usd: NumLike.nullish(),
  value_usd: NumLike.nullish(),
  h24_price_change_percentage: NumLike.nullish(),
  total_reserve_in_usd: NumLike.nullish(),
});

const BalanceEnvelope = z.object({
  data: z.object({
    id: z.string(),
    type: z.string(),
    attributes: z.object({
      wallet_address: z.string(),
      total_value_usd: NumLike.nullish(),
      total_holdings: z.number().int().nonnegative().nullish(),
      networks: z.array(z.object({
        network: z.string(),
        value_usd: NumLike.nullish(),
        holdings: z.number().int().nonnegative().nullish(),
        last_updated_at: z.string().nullish(),
      })).nullish(),
      balances: z.array(z.unknown()).nullish(),
    }),
  }),
});

const PnlTokenStatSchema = z.object({
  network: z.string(),
  address: z.string(),
  name: z.string().nullish(),
  symbol: z.string().nullish(),
  decimals: z.number().int().nonnegative().nullish(),
  realized_pnl_usd: NumLike.nullish(),
  unrealized_pnl_usd: NumLike.nullish(),
  average_buy_price_usd: NumLike.nullish(),
  average_sell_price_usd: NumLike.nullish(),
  total_buy_count: z.number().int().nonnegative().nullish(),
  total_sell_count: z.number().int().nonnegative().nullish(),
  total_buy_token_amount: NumLike.nullish(),
  total_sell_token_amount: NumLike.nullish(),
  total_buy_usd: NumLike.nullish(),
  total_sell_usd: NumLike.nullish(),
});

const PnlEnvelope = z.object({
  data: z.object({
    id: z.string(),
    type: z.string(),
    attributes: z.object({
      wallet_address: z.string(),
      total_realized_pnl_usd: NumLike.nullish(),
      total_unrealized_pnl_usd: NumLike.nullish(),
      total_tokens: z.number().int().nonnegative().nullish(),
      networks: z.array(z.object({
        network: z.string(),
        realized_pnl_usd: NumLike.nullish(),
        unrealized_pnl_usd: NumLike.nullish(),
        tokens: z.number().int().nonnegative().nullish(),
      })).nullish(),
      token_stats: z.array(z.unknown()).nullish(),
    }),
  }),
});

const TradeItemSchema = z.object({
  id: z.string(),
  type: z.string(),
  attributes: z.object({
    pool_address: z.string().nullish(),
    pool_dex: z.string().nullish(),
    block_number: z.number().int().nonnegative().nullish(),
    block_timestamp: z.string(),
    tx_hash: z.string(),
    tx_from_address: z.string(),
    kind: z.enum(['buy', 'sell']),
    from_token_address: z.string(),
    to_token_address: z.string(),
    from_token_amount: NumLike,
    to_token_amount: NumLike,
    price_from_in_usd: NumLike.nullish(),
    price_to_in_usd: NumLike.nullish(),
    volume_in_usd: NumLike.nullish(),
    is_anomalous: z.boolean().nullish(),
  }),
});

const TransferItemSchema = z.object({
  id: z.string(),
  type: z.string(),
  attributes: z.object({
    block_number: z.number().int().nonnegative().nullish(),
    tx_hash: z.string(),
    direction: z.enum(['in', 'out']),
    token_address: z.string(),
    amount_raw: z.string().nullish(),
    amount: NumLike,
    block_timestamp: z.string(),
    from_address: z.string(),
    to_address: z.string(),
    name: z.string().nullish(),
    symbol: z.string().nullish(),
    decimals: z.number().int().nonnegative().nullish(),
  }),
});

const ListEnvelope = z.object({
  data: z.array(z.unknown()),
  meta: z.object({ next_cursor: z.string().nullish() }).nullish(),
});

export interface WalletBalanceItem {
  network: string;
  address: string;
  tokenType: 'native' | 'spl';
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  coingeckoCoinId: string | null;
  balanceRaw: string | null;
  balance: number;
  priceUsd: number | null;
  valueUsd: number | null;
  h24PriceChangePct: number | null;
  totalReserveUsd: number | null;
}

export interface WalletBalancesSnapshot {
  walletAddress: string;
  totalValueUsd: number | null;
  totalHoldings: number;
  lastUpdatedAt: string | null;
  balances: WalletBalanceItem[];
}

export interface WalletTokenPnlStat {
  network: string;
  address: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  avgBuyPriceUsd: number | null;
  avgSellPriceUsd: number | null;
  totalBuyCount: number;
  totalSellCount: number;
  totalBuyAmount: number | null;
  totalSellAmount: number | null;
  totalBuyUsd: number | null;
  totalSellUsd: number | null;
}

export interface WalletPnlSnapshot {
  walletAddress: string;
  totalRealizedPnlUsd: number | null;
  totalUnrealizedPnlUsd: number | null;
  totalTokens: number;
  tokenStats: WalletTokenPnlStat[];
}

export interface WalletOnchainTrade {
  id: string;
  poolAddress: string | null;
  poolDex: string | null;
  blockNumber: number | null;
  at: string;
  txHash: string;
  txFromAddress: string;
  kind: 'buy' | 'sell';
  fromTokenAddress: string;
  toTokenAddress: string;
  fromTokenAmount: number;
  toTokenAmount: number;
  priceFromUsd: number | null;
  priceToUsd: number | null;
  volumeUsd: number | null;
  isAnomalous: boolean;
}

export interface WalletTradesPage {
  trades: WalletOnchainTrade[];
  nextCursor: string | null;
}

export interface WalletOnchainTransfer {
  id: string;
  blockNumber: number | null;
  txHash: string;
  direction: 'in' | 'out';
  tokenAddress: string;
  amountRaw: string | null;
  amount: number;
  at: string;
  fromAddress: string;
  toAddress: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
}

export interface WalletTransfersPage {
  transfers: WalletOnchainTransfer[];
  nextCursor: string | null;
}

export interface TrendingPoolSummary {
  poolAddress: string;
  baseTokenAddress: string;
  baseSymbol: string;
  pairName: string;
  dexName: string;
  liquidityUsd: number;
}

export interface PoolRecentTrade {
  walletAddress: string;
  kind: 'buy' | 'sell';
  volumeUsd: number;
  timestamp: string;
  txHash: string;
}

const TrendingPoolSchema = z.object({
  id: z.string().optional(),
  attributes: z.object({
    address: z.string().optional(),
    name: z.string().nullish(),
    reserve_in_usd: NumLike.nullish(),
  }),
  relationships: z.object({
    base_token: z.object({ data: z.object({ id: z.string().optional() }).nullish() }).nullish(),
    dex: z.object({ data: z.object({ id: z.string().optional() }).nullish() }).nullish(),
  }).nullish(),
});

const PoolTradeSchema = z.object({
  attributes: z.object({
    tx_from_address: z.string().nullish(),
    kind: z.enum(['buy', 'sell']).or(z.string()).nullish(),
    volume_in_usd: NumLike.nullish(),
    block_timestamp: z.string().nullish(),
    tx_hash: z.string().nullish(),
  }),
});

const BASE58_WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function extractSolanaAddress(id?: string): string {
  if (!id) return '';
  const parts = id.split('_');
  return parts.length > 1 ? parts.slice(1).join('_') : id;
}

export interface WalletOnchainSource {
  readonly name: string;
  getWalletBalances(address: string): Promise<WalletBalancesSnapshot | null>;
  getWalletPnl(address: string): Promise<WalletPnlSnapshot | null>;
  getWalletTrades(address: string, cursor?: string): Promise<WalletTradesPage>;
  getWalletTransfers(address: string, cursor?: string): Promise<WalletTransfersPage>;
  getTrendingPools?(limit?: number): Promise<TrendingPoolSummary[]>;
  getPoolRecentTrades?(poolAddress: string, minVolumeUsd?: number): Promise<PoolRecentTrade[]>;
}

export interface CoinGeckoWalletOptions extends HttpOptions {
  apiKey: string;
  baseUrl?: string;
  minIntervalMs?: number;
}

function normalizeProBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl?.trim() || GECKO_PRO_BASE_URL).replace(/\/$/, '');
  return raw === 'https://pro-api.coingecko.com' ? `${raw}/api/v3/onchain` : raw;
}

/**
 * CoinGecko Pro / Analyst Onchain Solana Wallet API client.
 * Requires an Analyst-tier (or higher) API key; never hits the free public GeckoTerminal endpoint.
 */
export class CoinGeckoWalletSource implements WalletOnchainSource {
  readonly name = 'coingecko-onchain-wallets';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly limiter: RateLimiter;

  constructor(private readonly opts: CoinGeckoWalletOptions) {
    const key = opts.apiKey?.trim();
    if (!key) throw new Error('CoinGecko Analyst/Pro API key is required for wallet endpoints');
    this.apiKey = key;
    this.baseUrl = normalizeProBaseUrl(opts.baseUrl);
    this.limiter = opts.limiter ?? new RateLimiter(opts.minIntervalMs ?? GECKO_PRO_MIN_INTERVAL_MS);
  }

  private get http(): HttpOptions {
    return {
      ...this.opts,
      limiter: this.limiter,
      headers: {
        accept: 'application/json',
        'x-cg-pro-api-key': this.apiKey,
        ...this.opts.headers,
      },
    };
  }

  async getWalletBalances(address: string): Promise<WalletBalancesSnapshot | null> {
    const url = `${this.baseUrl}/wallets/${encodeURIComponent(address)}/balances?networks=solana`;
    const { status, body } = await getJson(url, this.http);
    if (status === 404) return null;
    const parsed = BalanceEnvelope.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'wallet balances had an unexpected shape');
    const attr = parsed.data.data.attributes;
    const solNetwork = attr.networks?.find((n) => n.network === 'solana');
    const balances: WalletBalanceItem[] = [];
    for (const raw of attr.balances ?? []) {
      const item = BalanceEntrySchema.safeParse(raw);
      if (!item.success || item.data.network !== 'solana') continue;
      const b = item.data;
      const bal = toNumber(b.balance);
      if (bal === null || bal < 0) continue;
      balances.push({
        network: b.network,
        address: b.address,
        tokenType: b.token_type === 'native' ? 'native' : 'spl',
        name: b.name ?? null,
        symbol: b.symbol ?? null,
        decimals: b.decimals ?? null,
        coingeckoCoinId: b.coingecko_coin_id ?? null,
        balanceRaw: b.balance_raw ?? null,
        balance: bal,
        priceUsd: toNumber(b.price_usd),
        valueUsd: toNumber(b.value_usd),
        h24PriceChangePct: toNumber(b.h24_price_change_percentage),
        totalReserveUsd: toNumber(b.total_reserve_in_usd),
      });
    }
    return {
      walletAddress: attr.wallet_address,
      totalValueUsd: toNumber(solNetwork?.value_usd ?? attr.total_value_usd),
      totalHoldings: solNetwork?.holdings ?? attr.total_holdings ?? balances.length,
      lastUpdatedAt: solNetwork?.last_updated_at ?? null,
      balances,
    };
  }

  async getWalletPnl(address: string): Promise<WalletPnlSnapshot | null> {
    const url = `${this.baseUrl}/wallets/${encodeURIComponent(address)}/pnl?networks=solana`;
    const { status, body } = await getJson(url, this.http);
    if (status === 404) return null;
    const parsed = PnlEnvelope.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'wallet pnl had an unexpected shape');
    const attr = parsed.data.data.attributes;
    const solNetwork = attr.networks?.find((n) => n.network === 'solana');
    const tokenStats: WalletTokenPnlStat[] = [];
    for (const raw of attr.token_stats ?? []) {
      const stat = PnlTokenStatSchema.safeParse(raw);
      if (!stat.success || stat.data.network !== 'solana') continue;
      const s = stat.data;
      tokenStats.push({
        network: s.network,
        address: s.address,
        name: s.name ?? null,
        symbol: s.symbol ?? null,
        decimals: s.decimals ?? null,
        realizedPnlUsd: toNumber(s.realized_pnl_usd),
        unrealizedPnlUsd: toNumber(s.unrealized_pnl_usd),
        avgBuyPriceUsd: toNumber(s.average_buy_price_usd),
        avgSellPriceUsd: toNumber(s.average_sell_price_usd),
        totalBuyCount: s.total_buy_count ?? 0,
        totalSellCount: s.total_sell_count ?? 0,
        totalBuyAmount: toNumber(s.total_buy_token_amount),
        totalSellAmount: toNumber(s.total_sell_token_amount),
        totalBuyUsd: toNumber(s.total_buy_usd),
        totalSellUsd: toNumber(s.total_sell_usd),
      });
    }
    return {
      walletAddress: attr.wallet_address,
      totalRealizedPnlUsd: toNumber(solNetwork?.realized_pnl_usd ?? attr.total_realized_pnl_usd),
      totalUnrealizedPnlUsd: toNumber(solNetwork?.unrealized_pnl_usd ?? attr.total_unrealized_pnl_usd),
      totalTokens: solNetwork?.tokens ?? attr.total_tokens ?? tokenStats.length,
      tokenStats,
    };
  }

  async getWalletTrades(address: string, cursor?: string): Promise<WalletTradesPage> {
    const url = new URL(`${this.baseUrl}/networks/solana/wallets/${encodeURIComponent(address)}/trades`);
    if (cursor) url.searchParams.set('cursor', cursor);
    const { status, body } = await getJson(url.toString(), this.http);
    if (status === 404) return { trades: [], nextCursor: null };
    const parsed = ListEnvelope.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'wallet trades had an unexpected shape');
    const trades: WalletOnchainTrade[] = [];
    for (const raw of parsed.data.data) {
      const item = TradeItemSchema.safeParse(raw);
      if (!item.success) continue;
      const a = item.data.attributes;
      const fromAmount = toNumber(a.from_token_amount);
      const toAmount = toNumber(a.to_token_amount);
      const ts = Date.parse(a.block_timestamp);
      if (fromAmount === null || toAmount === null || fromAmount <= 0 || toAmount <= 0 || !Number.isFinite(ts)) continue;
      trades.push({
        id: item.data.id,
        poolAddress: a.pool_address ?? null,
        poolDex: a.pool_dex ?? null,
        blockNumber: a.block_number ?? null,
        at: new Date(ts).toISOString(),
        txHash: a.tx_hash,
        txFromAddress: a.tx_from_address,
        kind: a.kind,
        fromTokenAddress: a.from_token_address,
        toTokenAddress: a.to_token_address,
        fromTokenAmount: fromAmount,
        toTokenAmount: toAmount,
        priceFromUsd: toNumber(a.price_from_in_usd),
        priceToUsd: toNumber(a.price_to_in_usd),
        volumeUsd: toNumber(a.volume_in_usd),
        isAnomalous: a.is_anomalous === true,
      });
    }
    return { trades, nextCursor: parsed.data.meta?.next_cursor ?? null };
  }

  async getWalletTransfers(address: string, cursor?: string): Promise<WalletTransfersPage> {
    const url = new URL(`${this.baseUrl}/networks/solana/wallets/${encodeURIComponent(address)}/transfers`);
    if (cursor) url.searchParams.set('cursor', cursor);
    const { status, body } = await getJson(url.toString(), this.http);
    if (status === 404) return { transfers: [], nextCursor: null };
    const parsed = ListEnvelope.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'wallet transfers had an unexpected shape');
    const transfers: WalletOnchainTransfer[] = [];
    for (const raw of parsed.data.data) {
      const item = TransferItemSchema.safeParse(raw);
      if (!item.success) continue;
      const a = item.data.attributes;
      const amount = toNumber(a.amount);
      const ts = Date.parse(a.block_timestamp);
      if (amount === null || amount <= 0 || !Number.isFinite(ts)) continue;
      transfers.push({
        id: item.data.id,
        blockNumber: a.block_number ?? null,
        txHash: a.tx_hash,
        direction: a.direction,
        tokenAddress: a.token_address,
        amountRaw: a.amount_raw ?? null,
        amount,
        at: new Date(ts).toISOString(),
        fromAddress: a.from_address,
        toAddress: a.to_address,
        name: a.name ?? null,
        symbol: a.symbol ?? null,
        decimals: a.decimals ?? null,
      });
    }
    return { transfers, nextCursor: parsed.data.meta?.next_cursor ?? null };
  }

  async getTrendingPools(limit = 3): Promise<TrendingPoolSummary[]> {
    const url = `${this.baseUrl}/networks/solana/trending_pools?page=1`;
    const { status, body } = await getJson(url, this.http);
    if (status === 404) return [];
    const parsed = ListEnvelope.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'trending pools had an unexpected shape');
    const pools: TrendingPoolSummary[] = [];
    for (const raw of parsed.data.data) {
      const item = TrendingPoolSchema.safeParse(raw);
      if (!item.success) continue;
      const attrs = item.data.attributes;
      const poolAddress = attrs.address || extractSolanaAddress(item.data.id);
      const liquidityUsd = toNumber(attrs.reserve_in_usd) ?? 0;
      if (!poolAddress || liquidityUsd < 25_000) continue;
      const pairName = attrs.name ?? 'UNKNOWN / SOL';
      const baseSymbol = pairName.split('/')[0]?.trim() || 'TOKEN';
      const dexRaw = item.data.relationships?.dex?.data?.id ?? 'solana-dex';
      const dexName = dexRaw.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      pools.push({
        poolAddress,
        baseTokenAddress: extractSolanaAddress(item.data.relationships?.base_token?.data?.id),
        baseSymbol,
        pairName,
        dexName,
        liquidityUsd,
      });
      if (pools.length >= Math.max(1, limit)) break;
    }
    return pools;
  }

  async getPoolRecentTrades(poolAddress: string, minVolumeUsd = 500): Promise<PoolRecentTrade[]> {
    const min = Math.max(0, Math.round(minVolumeUsd));
    const url = `${this.baseUrl}/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades?trade_volume_in_usd_greater_than=${min}`;
    const { status, body } = await getJson(url, this.http);
    if (status === 404) return [];
    const parsed = ListEnvelope.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'pool trades had an unexpected shape');
    const byWallet = new Map<string, PoolRecentTrade>();
    for (const raw of parsed.data.data) {
      const item = PoolTradeSchema.safeParse(raw);
      if (!item.success) continue;
      const a = item.data.attributes;
      const walletAddress = a.tx_from_address?.trim() ?? '';
      if (!BASE58_WALLET.test(walletAddress)) continue;
      const volumeUsd = toNumber(a.volume_in_usd) ?? 0;
      if (!Number.isFinite(volumeUsd) || volumeUsd <= 0) continue;
      const prev = byWallet.get(walletAddress);
      if (prev && prev.volumeUsd >= volumeUsd) continue;
      const ts = a.block_timestamp && Number.isFinite(Date.parse(a.block_timestamp))
        ? new Date(a.block_timestamp).toISOString()
        : new Date().toISOString();
      byWallet.set(walletAddress, {
        walletAddress,
        kind: a.kind === 'sell' ? 'sell' : 'buy',
        volumeUsd: Math.round(volumeUsd * 100) / 100,
        timestamp: ts,
        txHash: a.tx_hash ?? '',
      });
    }
    return [...byWallet.values()].sort((a, b) => b.volumeUsd - a.volumeUsd).slice(0, 5);
  }
}
