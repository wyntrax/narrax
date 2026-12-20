import type { PrismaClient } from '@narra/database';
import { OpenAiCompatibleProvider, type LlmProvider } from '@narra/ai';
import { DEFAULT_TREG_SETUP_PACKS, INTEGRATION_SETTING_KEYS, effectiveIntegrations } from '@narra/shared';
import { readTregConfig, type TregConfig } from '@narra/narrative';

const TREG_SETTING_KEYS = INTEGRATION_SETTING_KEYS.filter((k) => k.startsWith('integrations.treg.'));
const COINGECKO_SETTING_KEYS = INTEGRATION_SETTING_KEYS.filter((k) => k.startsWith('integrations.coingecko.'));
const AI_SETTING_KEYS = INTEGRATION_SETTING_KEYS.filter((k) => k.startsWith('integrations.ai.'));

const AI_CACHE_TTL_MS = 10_000;
let aiCache: { expiresAt: number; signature: string; provider: LlmProvider | null } | null = null;

/** Clears the in-process AI provider cache so a save on the Admin page applies immediately. */
export function invalidateAiProviderCache(): void {
  aiCache = null;
}

/**
 * Reads the admin-managed AI provider settings (`AI_PROVIDER_API_KEY`, `AI_BASE_URL`, `AI_REQUEST_STYLE`)
 * with the environment as fallback. Cached briefly so hot chat/job paths stay fast while applying changes
 * within seconds without restarting.
 */
export async function aiProviderFromSettings(
  db: Pick<PrismaClient, 'systemSetting'>,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): Promise<LlmProvider | null> {
  const now = Date.now();
  if (aiCache && aiCache.expiresAt > now) return aiCache.provider;
  const rows = await db.systemSetting.findMany({ where: { key: { in: AI_SETTING_KEYS } }, select: { key: true, value: true } });
  const settings = effectiveIntegrations(rows, env).ai;
  const apiKey = settings.apiKey.value.trim();
  const baseUrl = settings.baseUrl.value.trim();
  const requestStyle = settings.requestStyle.value;
  const signature = `${apiKey}\n${baseUrl}\n${requestStyle}`;
  if (aiCache && aiCache.signature === signature) {
    aiCache.expiresAt = now + AI_CACHE_TTL_MS;
    return aiCache.provider;
  }
  const provider = apiKey
    ? new OpenAiCompatibleProvider({ apiKey, baseUrl, requestStyle, ...(fetchImpl ? { fetch: fetchImpl } : {}) })
    : null;
  aiCache = { expiresAt: now + AI_CACHE_TTL_MS, signature, provider };
  return provider;
}

export interface CoinGeckoIntegration {
  apiKey: string;
  baseUrl: string;
  minIntervalMs: number;
  maxInfoCallsPerRun: number;
}

/**
 * Reads the admin-managed CoinGecko Analyst / Pro Onchain settings with env fallback.
 * Returns null when disabled or no API key is configured, so the worker falls back to
 * the free public GeckoTerminal endpoint automatically without restarting.
 */
export async function coingeckoConfigFromSettings(
  db: Pick<PrismaClient, 'systemSetting'>,
  env: Record<string, string | undefined> = process.env,
): Promise<CoinGeckoIntegration | null> {
  const rows = await db.systemSetting.findMany({ where: { key: { in: COINGECKO_SETTING_KEYS } }, select: { key: true, value: true } });
  const settings = effectiveIntegrations(rows, env).coingecko;
  if (!settings.enabled.value || !settings.apiKey.value) return null;
  return {
    apiKey: settings.apiKey.value,
    baseUrl: settings.baseUrl.value,
    minIntervalMs: settings.minIntervalMs.value,
    maxInfoCallsPerRun: settings.maxInfoCallsPerRun.value,
  };
}

/**
 * Reads the admin-managed Treg settings with the environment as the fallback, and builds the same validated
 * config the worker used to read from env alone. Called per job so a token or enable change applies without
 * restarting the pipeline worker.
 */
export interface TregIntegration {
  config: TregConfig;
  token: string;
  org?: string;
}

export async function tregConfigFromSettings(
  db: Pick<PrismaClient, 'systemSetting'>,
  env: Record<string, string | undefined> = process.env,
): Promise<TregIntegration | null> {
  const rows = await db.systemSetting.findMany({ where: { key: { in: TREG_SETTING_KEYS } }, select: { key: true, value: true } });
  const settings = effectiveIntegrations(rows, env).treg;
  if (!settings.enabled.value) return null;
  if (!settings.token.value) throw new Error('TREG_TOKEN_REQUIRED');
  const merged: Record<string, string | undefined> = {
    ...env,
    TREG_NARRATIVE_ENABLED: 'true',
    TREG_TOKEN: settings.token.value,
    ...(settings.org.value ? { TREG_ORG: settings.org.value } : {}),
  };
  // A setup configured only from the admin page has no env topic list. Use one bounded default pack so the
  // enabled integration actually collects a watchlist instead of failing every run.
  if (!merged.TREG_NARRATIVE_PACKS?.trim() && !merged.TREG_NARRATIVE_TOPICS?.trim()) {
    merged.TREG_NARRATIVE_PACKS = DEFAULT_TREG_SETUP_PACKS;
  }
  const config = readTregConfig(merged);
  return config ? { config, token: settings.token.value, ...(settings.org.value ? { org: settings.org.value } : {}) } : null;
}
