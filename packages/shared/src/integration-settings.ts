import { z } from 'zod';

/**
 * Credentials and delivery settings for the external integrations the admin page can change.
 * Stored values win over the environment, so an operator can rotate a credential without a redeploy.
 * Only these exact keys can be written, and secrets are never returned by the admin API.
 */

// Telegram bot tokens are "<bot id>:<secret>". Only trim/preserve them; the Bot API is the real validator.
export const TelegramBotToken = z.string().trim().min(1).max(300);
// A numeric chat id (groups are negative, for example -1001234567890) or a public @channel name.
export const TelegramChatId = z.string().trim().min(1).max(100).regex(/^(?:-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/);
// Empty clears the optional health/status group override so it falls back to the main chat_id.
export const TelegramOptionalChatId = z.union([z.literal(''), TelegramChatId]);
export const TregToken = z.string().trim().min(1).max(500);
// Empty clears the optional organisation header without falling back to an environment value.
export const TregOrg = z.string().trim().max(200);
export const WyntraxApiUrl = z.string().trim().max(500).refine(
  v => v === '' || /^https:\/\/[^\s#]+$/i.test(v) || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s#]*)?$/i.test(v)
);
export const WyntraxApiKey = z.string().trim().min(1).max(300);
export const WyntraxCreatorId = z.string().trim().max(128);
export const CoinGeckoApiKey = z.string().trim().min(1).max(300);
export const CoinGeckoBaseUrl = z.string().trim().max(500).refine(
  v => v === '' || /^https:\/\/[^\s#]+$/i.test(v) || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s#]*)?$/i.test(v)
);
export const AiApiKey = z.string().trim().min(1).max(300);
export const AiBaseUrl = z.string().trim().max(500).refine(
  v => v === '' || /^https:\/\/[^\s#]+$/i.test(v) || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s#]*)?$/i.test(v)
);
export const AiRequestStyle = z.enum(['standard', 'bare', 'full']);
export const AI_DEFAULT_BASE_URL = 'https://api.vikey.ai/v1';
export const AI_DEFAULT_REQUEST_STYLE = 'standard' as const;

export const COINGECKO_ONCHAIN_DEFAULT_URL = 'https://pro-api.coingecko.com/api/v3/onchain';
export const COINGECKO_DEFAULT_MIN_INTERVAL_MS = 1_200;
export const COINGECKO_DEFAULT_MAX_INFO_CALLS = 40;

export const INTEGRATION_SETTING_SCHEMAS = {
  'integrations.telegram.enabled': z.boolean(),
  'integrations.telegram.bot_token': TelegramBotToken,
  'integrations.telegram.chat_id': TelegramChatId,
  'integrations.telegram.health_chat_id': TelegramOptionalChatId,
  // A call older than this is not worth posting. 1 day is the practical ceiling for a research alert.
  'integrations.telegram.max_age_min': z.number().int().min(1).max(1_440),
  'integrations.telegram.max_per_run': z.number().int().min(1).max(20),
  'integrations.telegram.send_delay_ms': z.number().int().min(0).max(60_000),
  'integrations.telegram.allow_unknown_safety': z.boolean(),
  'integrations.treg.enabled': z.boolean(),
  'integrations.treg.token': TregToken,
  'integrations.treg.org': TregOrg,
  'integrations.wyntrax.enabled': z.boolean(),
  'integrations.wyntrax.api_url': WyntraxApiUrl,
  'integrations.wyntrax.api_key': WyntraxApiKey,
  'integrations.wyntrax.creator_id': WyntraxCreatorId,
  'integrations.coingecko.enabled': z.boolean(),
  'integrations.coingecko.api_key': CoinGeckoApiKey,
  'integrations.coingecko.base_url': CoinGeckoBaseUrl,
  'integrations.coingecko.min_interval_ms': z.number().int().min(200).max(60_000),
  'integrations.coingecko.max_info_calls_per_run': z.number().int().min(1).max(120),
  'integrations.ai.api_key': AiApiKey,
  'integrations.ai.base_url': AiBaseUrl,
  'integrations.ai.request_style': AiRequestStyle,
} as const;

export type IntegrationSettingKey = keyof typeof INTEGRATION_SETTING_SCHEMAS;
export const INTEGRATION_SETTING_KEYS = Object.keys(INTEGRATION_SETTING_SCHEMAS) as IntegrationSettingKey[];

/** Values that must never be returned to a browser or written to the audit log. */
export const SECRET_INTEGRATION_KEYS = ['integrations.telegram.bot_token', 'integrations.treg.token', 'integrations.wyntrax.api_key', 'integrations.coingecko.api_key', 'integrations.ai.api_key'] as const satisfies readonly IntegrationSettingKey[];

export const isSecretIntegrationKey = (key: string): key is (typeof SECRET_INTEGRATION_KEYS)[number] =>
  (SECRET_INTEGRATION_KEYS as readonly string[]).includes(key);

/** The body the admin page sends. Unknown keys are refused, never silently stored. */
export const IntegrationSettingsInput = z.object(INTEGRATION_SETTING_SCHEMAS).partial().strict();
export type IntegrationSettingsInputValue = z.infer<typeof IntegrationSettingsInput>;

export type SettingSource = 'database' | 'environment' | 'default';
export interface Sourced<T> { value: T; source: SettingSource }

export interface TelegramIntegrationSettings {
  enabled: Sourced<boolean>;
  botToken: Sourced<string>;
  chatId: Sourced<string>;
  /** Optional separate group chat ID for operational NARRAX FEED HEALTH notices. Blank falls back to chatId. */
  healthChatId: Sourced<string>;
  maxAgeMin: Sourced<number>;
  maxPerRun: Sourced<number>;
  sendDelayMs: Sourced<number>;
  /** When true, Telegram posts PASS and UNKNOWN safety alerts (BLOCK rugs are always withheld). */
  allowUnknownSafety: Sourced<boolean>;
}

export interface TregIntegrationSettings {
  enabled: Sourced<boolean>;
  token: Sourced<string>;
  org: Sourced<string>;
}

export interface WyntraxIntegrationSettings {
  enabled: Sourced<boolean>;
  apiUrl: Sourced<string>;
  apiKey: Sourced<string>;
  creatorId: Sourced<string>;
}

export interface CoinGeckoIntegrationSettings {
  enabled: Sourced<boolean>;
  apiKey: Sourced<string>;
  baseUrl: Sourced<string>;
  minIntervalMs: Sourced<number>;
  maxInfoCallsPerRun: Sourced<number>;
}

export interface AiIntegrationSettings {
  apiKey: Sourced<string>;
  baseUrl: Sourced<string>;
  requestStyle: Sourced<'standard' | 'bare' | 'full'>;
}

export interface EffectiveIntegrations {
  telegram: TelegramIntegrationSettings;
  treg: TregIntegrationSettings;
  wyntrax: WyntraxIntegrationSettings;
  coingecko: CoinGeckoIntegrationSettings;
  ai: AiIntegrationSettings;
  /** Keys that are stored but no longer validate. They are ignored, never applied. */
  invalid: string[];
}

export type IntegrationRow = { key: string; value: unknown };

const num = (raw: string | undefined, fallback: number, allowZero = false): number => {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && (allowZero ? n >= 0 : n > 0) ? n : fallback;
};

function storedValue(rows: readonly IntegrationRow[], key: IntegrationSettingKey, invalid: Set<string>): unknown {
  const row = rows.find(value => value.key === key);
  if (!row) return undefined;
  const parsed = INTEGRATION_SETTING_SCHEMAS[key].safeParse(row.value);
  if (!parsed.success) {
    invalid.add(key);
    return undefined;
  }
  return parsed.data;
}

const sourced = <T>(value: T, source: SettingSource): Sourced<T> => ({ value, source });

export function effectiveIntegrations(rows: readonly IntegrationRow[], env: Record<string, string | undefined> = process.env): EffectiveIntegrations {
  const invalid = new Set<string>();
  const get = (key: IntegrationSettingKey) => storedValue(rows, key, invalid);
  const envText = (raw: string | undefined) => raw?.trim() ?? '';
  const pickText = (key: IntegrationSettingKey, envValue: string): Sourced<string> => {
    const stored = get(key);
    if (stored !== undefined) return sourced(stored as string, 'database');
    const value = envText(envValue);
    return value ? sourced(value, 'environment') : sourced('', 'default');
  };
  const pickNumber = (key: IntegrationSettingKey, envValue: string | undefined, fallback: number, allowZero = false): Sourced<number> => {
    const stored = get(key);
    if (stored !== undefined) return sourced(stored as number, 'database');
    if (envValue != null && envValue.trim() !== '') {
      const parsed = Number(envValue);
      const schema = INTEGRATION_SETTING_SCHEMAS[key] as z.ZodNumber;
      const min = allowZero ? 0 : 1;
      if (Number.isFinite(parsed) && parsed >= min) {
        const max = schema.maxValue ?? Number.MAX_SAFE_INTEGER;
        const value = Math.round(parsed);
        // Match the worker's historical behavior: a too-large env value is clamped, never treated as a new ceiling.
        return sourced(Math.min(Math.max(value, min), max), 'environment');
      }
    }
    return sourced(fallback, 'default');
  };

  const storedEnabled = get('integrations.telegram.enabled');
  const telegramEnabled = storedEnabled !== undefined
    ? sourced(storedEnabled as boolean, 'database')
    : envText(env.TELEGRAM_ENABLED).toLowerCase() === 'false'
      ? sourced(false, 'environment')
      : env.TELEGRAM_ENABLED != null && envText(env.TELEGRAM_ENABLED) !== ''
        ? sourced(true, 'environment')
        : sourced(true, 'default');

  const storedAllowUnknown = get('integrations.telegram.allow_unknown_safety');
  const telegramAllowUnknown = storedAllowUnknown !== undefined
    ? sourced(storedAllowUnknown as boolean, 'database')
    : envText(env.TELEGRAM_ALLOW_UNKNOWN_SAFETY).toLowerCase() === 'false'
      ? sourced(false, 'environment')
      : env.TELEGRAM_ALLOW_UNKNOWN_SAFETY != null && envText(env.TELEGRAM_ALLOW_UNKNOWN_SAFETY) !== ''
        ? sourced(true, 'environment')
        : sourced(true, 'default');

  const storedTregEnabled = get('integrations.treg.enabled');
  const tregEnabled = storedTregEnabled !== undefined
    ? sourced(storedTregEnabled as boolean, 'database')
    : env.TREG_NARRATIVE_ENABLED != null && envText(env.TREG_NARRATIVE_ENABLED) !== ''
      ? sourced(envText(env.TREG_NARRATIVE_ENABLED) === 'true', 'environment')
      : sourced(false, 'default');

  const storedWyntraxEnabled = get('integrations.wyntrax.enabled');
  const wyntraxEnabled = storedWyntraxEnabled !== undefined
    ? sourced(storedWyntraxEnabled as boolean, 'database')
    : envText(env.WYNTRAX_API_KEY) !== ''
      ? sourced(true, 'environment')
      : sourced(false, 'default');

  const storedWyntraxUrl = get('integrations.wyntrax.api_url') as string | undefined;
  const wyntraxApiUrl = storedWyntraxUrl !== undefined && storedWyntraxUrl !== ''
    ? sourced(storedWyntraxUrl, 'database')
    : envText(env.WYNTRAX_API_URL) !== ''
      ? sourced(envText(env.WYNTRAX_API_URL), 'environment')
      : sourced('https://wyntrax.xyz', 'default');

  const storedCgEnabled = get('integrations.coingecko.enabled');
  const coingeckoEnabled = storedCgEnabled !== undefined
    ? sourced(storedCgEnabled as boolean, 'database')
    : envText(env.COINGECKO_API_KEY) !== ''
      ? sourced(true, 'environment')
      : sourced(false, 'default');

  const storedCgUrl = get('integrations.coingecko.base_url') as string | undefined;
  const coingeckoBaseUrl = storedCgUrl !== undefined && storedCgUrl !== ''
    ? sourced(storedCgUrl, 'database')
    : envText(env.COINGECKO_ONCHAIN_BASE_URL) !== ''
      ? sourced(envText(env.COINGECKO_ONCHAIN_BASE_URL), 'environment')
      : sourced(COINGECKO_ONCHAIN_DEFAULT_URL, 'default');

  const storedAiUrl = get('integrations.ai.base_url') as string | undefined;
  const aiBaseUrl = storedAiUrl !== undefined && storedAiUrl !== ''
    ? sourced(storedAiUrl, 'database')
    : envText(env.AI_BASE_URL) !== ''
      ? sourced(envText(env.AI_BASE_URL), 'environment')
      : sourced(AI_DEFAULT_BASE_URL, 'default');

  const storedAiStyle = get('integrations.ai.request_style') as 'standard' | 'bare' | 'full' | undefined;
  const envAiStyle = envText(env.AI_REQUEST_STYLE);
  const envAiStyleParsed = AiRequestStyle.safeParse(envAiStyle);
  const aiRequestStyle: Sourced<'standard' | 'bare' | 'full'> = storedAiStyle !== undefined
    ? sourced(storedAiStyle, 'database')
    : envAiStyleParsed.success
      ? sourced(envAiStyleParsed.data, 'environment')
      : sourced(AI_DEFAULT_REQUEST_STYLE, 'default');

  return {
    telegram: {
      enabled: telegramEnabled,
      botToken: pickText('integrations.telegram.bot_token', env.TELEGRAM_BOT_TOKEN ?? ''),
      chatId: pickText('integrations.telegram.chat_id', env.TELEGRAM_CHAT_ID ?? ''),
      healthChatId: pickText('integrations.telegram.health_chat_id', env.TELEGRAM_HEALTH_CHAT_ID ?? ''),
      maxAgeMin: pickNumber('integrations.telegram.max_age_min', env.TELEGRAM_MAX_AGE_MIN, 15),
      maxPerRun: pickNumber('integrations.telegram.max_per_run', env.TELEGRAM_MAX_PER_RUN, 10),
      sendDelayMs: pickNumber('integrations.telegram.send_delay_ms', env.TELEGRAM_SEND_DELAY_MS, 1_200, true),
      allowUnknownSafety: telegramAllowUnknown,
    },
    treg: {
      enabled: tregEnabled,
      token: pickText('integrations.treg.token', env.TREG_TOKEN ?? ''),
      org: pickText('integrations.treg.org', env.TREG_ORG ?? ''),
    },
    wyntrax: {
      enabled: wyntraxEnabled,
      apiUrl: wyntraxApiUrl,
      apiKey: pickText('integrations.wyntrax.api_key', env.WYNTRAX_API_KEY ?? ''),
      creatorId: pickText('integrations.wyntrax.creator_id', env.WYNTRAX_CREATOR_ID ?? ''),
    },
    coingecko: {
      enabled: coingeckoEnabled,
      apiKey: pickText('integrations.coingecko.api_key', env.COINGECKO_API_KEY ?? ''),
      baseUrl: coingeckoBaseUrl,
      minIntervalMs: pickNumber('integrations.coingecko.min_interval_ms', env.COINGECKO_MIN_INTERVAL_MS, COINGECKO_DEFAULT_MIN_INTERVAL_MS),
      maxInfoCallsPerRun: pickNumber('integrations.coingecko.max_info_calls_per_run', env.COINGECKO_MAX_INFO_CALLS_PER_RUN, COINGECKO_DEFAULT_MAX_INFO_CALLS),
    },
    ai: {
      apiKey: pickText('integrations.ai.api_key', env.AI_PROVIDER_API_KEY ?? ''),
      baseUrl: aiBaseUrl,
      requestStyle: aiRequestStyle,
    },
    invalid: [...invalid],
  };
}

/** Telegram delivery needs all three: an explicit on switch, a bot token and a target chat. */
export const telegramConfigured = (settings: TelegramIntegrationSettings): boolean =>
  settings.enabled.value && !!settings.botToken.value && !!settings.chatId.value;

/** Treg ingestion needs an explicit on switch and a token. */
export const tregConfigured = (settings: TregIntegrationSettings): boolean =>
  settings.enabled.value && !!settings.token.value;

/** A small, bounded watchlist for a Treg setup that has no topic pack or custom topics in the environment. */
export const DEFAULT_TREG_SETUP_PACKS = 'trencher';
