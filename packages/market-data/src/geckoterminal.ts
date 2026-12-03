import { z } from 'zod';
import { getJson, toNumber, type HttpOptions } from './http';
import { RateLimiter } from './limiter';
import { MarketDataError, USDC_MINT, WSOL_MINT, type LaunchSource, type NewPool, type TokenInfo, type TokenInfoSource } from './types';

/**
 * The documented free limit is 30 calls a minute, but bursts of about six calls
 * (one pool call plus five token-info calls) are consistently rejected with HTTP 429.
 * A controlled probe sustained 11/11 calls at 12 s spacing, so pace at 15 s
 * (four calls a minute). That leaves headroom for launch discovery and keeps
 * holder lookups from spending the whole run on throttling.
 */
export const GECKO_MIN_INTERVAL_MS = 15_000;
/** Default pacing for CoinGecko Pro / Analyst Onchain API (500 req/min, 500k credits/mo). */
export const GECKO_PRO_MIN_INTERVAL_MS = 1_200;
export const GECKO_PRO_BASE_URL = 'https://pro-api.coingecko.com/api/v3/onchain';

const InfoBody = z.object({
  data: z.object({
    id: z.string(),
    attributes: z.object({
      address: z.string(),
      name: z.string().nullish(),
      symbol: z.string().nullish(),
      websites: z.array(z.string()).nullish(),
      twitter_handle: z.string().nullish(),
      holders: z.object({
        count: z.number().nullish(),
        last_updated: z.string().nullish(),
        distribution_percentage: z.object({ top_10: z.union([z.string(), z.number()]).nullish() }).nullish(),
      }).nullish(),
      mint_authority: z.string().nullish(),
      freeze_authority: z.string().nullish(),
      is_honeypot: z.unknown().optional(),
    }),
  }),
});

const PoolsBody = z.object({
  data: z.array(z.unknown()),
  included: z.array(z.unknown()).nullish(),
});
const Pool = z.object({
  attributes: z.object({ address: z.string(), name: z.string().nullish(), pool_created_at: z.string().nullish(), reserve_in_usd: z.union([z.string(), z.number()]).nullish() }),
  relationships: z.object({ base_token: z.object({ data: z.object({ id: z.string() }).nullish() }).nullish() }).nullish(),
});
const IncludedToken = z.object({ id: z.string(), attributes: z.object({ address: z.string().nullish(), name: z.string().nullish(), symbol: z.string().nullish() }) });

/**
 * An authority field is an address when the authority is still active. The source's spelling for "renounced" is
 * not documented, so only an address-looking string counts as active, "no"/"false" counts as renounced, and
 * anything else (including null) is reported as unknown.
 */
export function parseAuthority(v: string | null | undefined): boolean | null {
  if (v == null) return null;
  const s = v.trim();
  if (s === '') return null;
  if (/^(no|none|false|renounced)$/i.test(s)) return false;
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) ? true : null;
}

export interface GeckoOptions extends HttpOptions {
  baseUrl?: string;
  /** CoinGecko Pro / Analyst API key (`x-cg-pro-api-key`). Routes to CoinGecko Onchain API when set. */
  apiKey?: string;
  /** Override per-request spacing (ms). Defaults to 1.2s with an API key or 15s on the public endpoint. */
  minIntervalMs?: number;
}

/**
 * Token metadata, holder count and concentration, and newly created pools from GeckoTerminal
 * (public free API, or CoinGecko Pro / Analyst Onchain API when `apiKey` is provided).
 * The holder fields are marked beta by the provider, and the top-10 share is of total supply, so it can include
 * liquidity pool and exchange accounts and may overstate concentration. Treat both as estimates.
 * Response shapes come from the public docs; confirm against one real response before relying on them.
 */
export class GeckoTerminalSource implements TokenInfoSource, LaunchSource {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly limiter: RateLimiter;
  constructor(private readonly opts: GeckoOptions = {}) {
    const key = opts.apiKey?.trim() || null;
    this.apiKey = key;
    this.name = key ? 'coingecko-onchain' : 'geckoterminal';
    const rawBase = (opts.baseUrl || (key ? GECKO_PRO_BASE_URL : 'https://api.geckoterminal.com/api/v2')).replace(/\/$/, '');
    // Operators commonly supply the public origin; normalize root origins to their versioned API paths.
    if (rawBase === 'https://api.geckoterminal.com') {
      this.baseUrl = `${rawBase}/api/v2`;
    } else if (rawBase === 'https://pro-api.coingecko.com') {
      this.baseUrl = `${rawBase}/api/v3/onchain`;
    } else {
      this.baseUrl = rawBase;
    }
    const interval = opts.minIntervalMs ?? (key ? GECKO_PRO_MIN_INTERVAL_MS : GECKO_MIN_INTERVAL_MS);
    this.limiter = opts.limiter ?? new RateLimiter(interval);
  }
  private get http(): HttpOptions {
    const authHeaders: Record<string, string> = this.apiKey
      ? { accept: 'application/json', 'x-cg-pro-api-key': this.apiKey }
      : { accept: 'application/json;version=20230302' };
    return { ...this.opts, limiter: this.limiter, headers: { ...authHeaders, ...this.opts.headers } };
  }

  async getTokenInfo(mint: string): Promise<TokenInfo | null> {
    const { status, body } = await getJson(`${this.baseUrl}/networks/solana/tokens/${encodeURIComponent(mint)}/info`, this.http);
    if (status === 404) return null;
    const parsed = InfoBody.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'token info had an unexpected shape');
    const a = parsed.data.data.attributes;
    if (a.address !== mint || parsed.data.data.id !== `solana_${mint}`) throw new MarketDataError('shape', 'token info mint mismatch');
    const count = a.holders?.count;
    const top10 = toNumber(a.holders?.distribution_percentage?.top_10);
    return {
      mint,
      name: a.name ?? null,
      symbol: a.symbol ?? null,
      // Zero holders or an out-of-range percentage means "no usable data", not a measurement.
      holders: typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : null,
      holdersUpdatedAt: a.holders?.last_updated && Number.isFinite(Date.parse(a.holders.last_updated)) ? new Date(a.holders.last_updated) : null,
      top10Pct: top10 != null && top10 >= 0 && top10 <= 100 ? top10 : null,
      mintAuthorityActive: parseAuthority(a.mint_authority),
      freezeAuthorityActive: parseAuthority(a.freeze_authority),
      isHoneypot: typeof a.is_honeypot === 'boolean' ? a.is_honeypot : null,
      websites: (a.websites ?? []).filter((w) => /^https?:\/\//i.test(w)).slice(0, 5),
      twitterHandle: a.twitter_handle ?? null,
    };
  }

  /** Most recently created Solana pools (one page, about 20). Pools with no readable token or time are skipped. */
  async getNewPools(): Promise<NewPool[]> {
    return this.getPools('new_pools');
  }
  /** A sampled discovery source, not a recommendation or paid ranking. */
  async getTrendingPools(): Promise<NewPool[]> {
    return this.getPools('trending_pools');
  }
  private async getPools(kind:'new_pools'|'trending_pools'): Promise<NewPool[]> {
    const { body } = await getJson(`${this.baseUrl}/networks/solana/${kind}?include=base_token&page=1`, this.http);
    const parsed = PoolsBody.safeParse(body);
    if (!parsed.success) throw new MarketDataError('shape', 'new pools had an unexpected shape');
    const tokens = new Map<string, z.infer<typeof IncludedToken>>();
    for (const inc of parsed.data.included ?? []) {
      const t = IncludedToken.safeParse(inc);
      if (t.success) tokens.set(t.data.id, t.data);
    }
    const out: NewPool[] = [];
    for (const item of parsed.data.data) {
      const p = Pool.safeParse(item);
      if (!p.success) continue;
      const tokenId = p.data.relationships?.base_token?.data?.id;
      if (!tokenId || !p.data.attributes.pool_created_at) continue;
      const createdAt = new Date(p.data.attributes.pool_created_at);
      if (Number.isNaN(createdAt.getTime())) continue;
      const inc = tokens.get(tokenId);
      const mint = inc?.attributes.address ?? tokenId.replace(/^solana_/, '');
      if (mint === WSOL_MINT || mint === USDC_MINT || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) continue;
      const poolName = p.data.attributes.name ?? '';
      out.push({
        mint,
        symbol: inc?.attributes.symbol ?? poolName.split('/')[0]?.trim() ?? '',
        name: inc?.attributes.name ?? poolName.split('/')[0]?.trim() ?? '',
        poolAddress: p.data.attributes.address,
        createdAt,
        liquidityUsd: toNumber(p.data.attributes.reserve_in_usd),
      });
    }
    return out;
  }
}
