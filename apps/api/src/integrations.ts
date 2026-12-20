import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@narra/database';
import { LlmError, OpenAiCompatibleProvider } from '@narra/ai';
import {
  AI_DEFAULT_BASE_URL,
  AiApiKey,
  AiBaseUrl,
  AiRequestStyle,
  COINGECKO_ONCHAIN_DEFAULT_URL,
  CoinGeckoApiKey,
  CoinGeckoBaseUrl,
  effectiveIntegrations,
  INTEGRATION_SETTING_KEYS,
  IntegrationSettingsInput,
  isSecretIntegrationKey,
  sanitizeUntrusted,
  TelegramBotToken,
  TelegramChatId,
  type IntegrationSettingKey,
} from '@narra/shared';
import { TelegramBotApiTransport, invalidateAiProviderCache, loadAiConfig, type TelegramSendResult } from '@narra/worker-pipeline';
import { makeRequireAdmin, type AccountDeps } from './account';
import { invalidateWyntraxCheckConfig } from './entitlements/wyntraxCheck';

const Reason = z.string().min(1).max(1_000);
const TestBody = z.object({
  chatId: TelegramChatId.optional(),
  botToken: TelegramBotToken.optional(),
}).strict();
const CoinGeckoTestBody = z.object({
  apiKey: CoinGeckoApiKey.optional(),
  baseUrl: CoinGeckoBaseUrl.optional(),
}).strict();
const AiTestBody = z.object({
  apiKey: AiApiKey.optional(),
  baseUrl: AiBaseUrl.optional(),
  requestStyle: AiRequestStyle.optional(),
  model: z.string().trim().min(1).max(80).optional(),
}).strict();

export type TelegramTestSender = (input: { chatId: string; token: string }, text: string) => Promise<TelegramSendResult>;

export interface IntegrationDeps extends Pick<AccountDeps, 'db' | 'verifier'> {
  telegramSend?: TelegramTestSender;
  /** Injected in tests so CoinGecko probe never leaves the process. */
  fetch?: typeof fetch;
  /** Environment fallback. Defaults to process.env; tests set it so a developer's shell cannot change a result. */
  env?: Record<string, string | undefined>;
}

const cleanReason = (value: string) => sanitizeUntrusted(value, 300).trim();

/** Never store a credential in the audit log. The action still records that it changed. */
const auditValue = (key: string, value: unknown): Prisma.InputJsonValue => {
  if (isSecretIntegrationKey(key)) return value == null || value === '' ? '<unset>' : '<set>';
  return (value ?? null) as Prisma.InputJsonValue;
};

/**
 * Admin-managed credentials for the outbound integrations:
 *   - the Telegram group chat that receives token alerts (plus its bot token and delivery limits)
 *   - the Treg API token used by narrative ingestion (plus an optional organisation)
 *
 * The database wins over the environment, secrets are write-only (GET reports only configured/source), and every
 * change needs a reason and is audited without the value. The pipeline worker re-reads these rows on every job, so
 * a change applies without a restart. Nothing here can trade.
 */
export function registerIntegrationRoutes(app: FastifyInstance, deps: IntegrationDeps): void {
  const db: PrismaClient = deps.db;
  const env = deps.env ?? process.env;
  const opts = { preHandler: makeRequireAdmin(deps), config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const testOpts = { preHandler: makeRequireAdmin(deps), config: { rateLimit: { max: 5, timeWindow: '1 minute' } } };
  const bad = (reply: { code(n: number): { send(b: unknown): unknown } }, error = 'INVALID_INPUT', extra: Record<string, unknown> = {}) => reply.code(400).send({ error, ...extra });

  async function rows() {
    return db.systemSetting.findMany({
      where: { key: { in: [...INTEGRATION_SETTING_KEYS] } },
      select: { key: true, value: true },
    });
  }

  async function view() {
    const effective = effectiveIntegrations(await rows(), env);
    return {
      telegram: {
        enabled: effective.telegram.enabled,
        chatId: { value: effective.telegram.chatId.value || null, source: effective.telegram.chatId.source },
        healthChatId: { value: effective.telegram.healthChatId.value || null, source: effective.telegram.healthChatId.source },
        botToken: { configured: !!effective.telegram.botToken.value, source: effective.telegram.botToken.source },
        maxAgeMin: effective.telegram.maxAgeMin,
        maxPerRun: effective.telegram.maxPerRun,
        sendDelayMs: effective.telegram.sendDelayMs,
        allowUnknownSafety: effective.telegram.allowUnknownSafety,
      },
      treg: {
        enabled: effective.treg.enabled,
        token: { configured: !!effective.treg.token.value, source: effective.treg.token.source },
        org: { value: effective.treg.org.value || null, source: effective.treg.org.source },
      },
      wyntrax: {
        enabled: effective.wyntrax.enabled,
        apiUrl: { value: effective.wyntrax.apiUrl.value || null, source: effective.wyntrax.apiUrl.source },
        apiKey: { configured: !!effective.wyntrax.apiKey.value, source: effective.wyntrax.apiKey.source },
        creatorId: { value: effective.wyntrax.creatorId.value || null, source: effective.wyntrax.creatorId.source },
      },
      coingecko: {
        enabled: effective.coingecko.enabled,
        apiKey: { configured: !!effective.coingecko.apiKey.value, source: effective.coingecko.apiKey.source },
        baseUrl: { value: effective.coingecko.baseUrl.value || null, source: effective.coingecko.baseUrl.source },
        minIntervalMs: effective.coingecko.minIntervalMs,
        maxInfoCallsPerRun: effective.coingecko.maxInfoCallsPerRun,
      },
      ai: {
        apiKey: { configured: !!effective.ai.apiKey.value, source: effective.ai.apiKey.source },
        baseUrl: { value: effective.ai.baseUrl.value || null, source: effective.ai.baseUrl.source },
        requestStyle: effective.ai.requestStyle,
      },
      invalid: effective.invalid,
    };
  }

  app.get('/v1/admin/integrations', opts, async () => view());

  app.put('/v1/admin/integrations', opts, async (req, reply) => {
    const body = z.object({ settings: IntegrationSettingsInput, reason: Reason }).strict().safeParse(req.body);
    if (!body.success) return bad(reply);
    const reason = cleanReason(body.data.reason);
    const settings = body.data.settings;
    if (!reason || Object.keys(settings).length === 0) return bad(reply);

    const before = new Map((await rows()).map((row) => [row.key, row.value]));
    const effective = effectiveIntegrations([...before].map(([key, value]) => ({ key, value })), env);

    // Enabling an integration must leave it usable. A token that already comes from the environment counts.
    if (settings['integrations.telegram.enabled'] === true) {
      const token = settings['integrations.telegram.bot_token'] ?? effective.telegram.botToken.value;
      const chatId = settings['integrations.telegram.chat_id'] ?? effective.telegram.chatId.value;
      if (!token || !chatId) return bad(reply, 'TELEGRAM_NOT_CONFIGURED');
    }
    if (settings['integrations.treg.enabled'] === true) {
      const token = settings['integrations.treg.token'] ?? effective.treg.token.value;
      if (!token) return bad(reply, 'TREG_TOKEN_REQUIRED');
    }
    if (settings['integrations.wyntrax.enabled'] === true) {
      const apiKey = settings['integrations.wyntrax.api_key'] ?? effective.wyntrax.apiKey.value;
      if (!apiKey) return bad(reply, 'WYNTRAX_KEY_REQUIRED');
    }
    if (settings['integrations.coingecko.enabled'] === true) {
      const apiKey = settings['integrations.coingecko.api_key'] ?? effective.coingecko.apiKey.value;
      if (!apiKey) return bad(reply, 'COINGECKO_KEY_REQUIRED');
    }

    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const [key, value] of Object.entries(settings) as [IntegrationSettingKey, unknown][]) {
      writes.push(db.systemSetting.upsert({
        where: { key },
        create: { key, value: value as Prisma.InputJsonValue },
        update: { value: value as Prisma.InputJsonValue },
      }));
      writes.push(db.auditLog.create({
        data: {
          userId: req.userId!,
          action: 'integration.settings_changed',
          detail: { key, before: auditValue(key, before.get(key)), after: auditValue(key, value), reason },
        },
      }));
    }
    await db.$transaction(writes);
    if (Object.keys(settings).some((k) => k.startsWith('integrations.wyntrax.'))) {
      invalidateWyntraxCheckConfig();
    }
    if (Object.keys(settings).some((k) => k.startsWith('integrations.ai.'))) {
      invalidateAiProviderCache();
    }
    return view();
  });

  // Sends one short message with the entered values, or the effective saved values when a field is left out.
  // It never saves anything and the response never contains the token.
  app.post('/v1/admin/integrations/telegram/test', testOpts, async (req, reply) => {
    const body = TestBody.safeParse(req.body ?? {});
    if (!body.success) return bad(reply);
    const effective = effectiveIntegrations(await rows(), env).telegram;
    const chatId = body.data.chatId ?? effective.chatId.value;
    const token = body.data.botToken ?? effective.botToken.value;
    if (!chatId || !token) return bad(reply, 'TELEGRAM_NOT_CONFIGURED');
    const text = 'NARRAX admin test. Token alerts will post to this chat. Research only.';
    const send: TelegramTestSender = deps.telegramSend ?? ((input, message) =>
      new TelegramBotApiTransport(input.token, env.TELEGRAM_API_BASE).send(input.chatId, message));
    let result: TelegramSendResult;
    try {
      result = await send({ chatId, token }, text);
    } catch {
      return reply.code(502).send({ error: 'TELEGRAM_TEST_FAILED' });
    }
    if (!result.ok) return reply.code(502).send({ error: 'TELEGRAM_TEST_FAILED', description: result.description ?? 'Telegram rejected the message' });
    await db.auditLog.create({ data: { userId: req.userId!, action: 'integration.telegram_tested', detail: { chatId } } });
    return { ok: true, ...(result.messageId ? { messageId: result.messageId } : {}) };
  });

  // Probes the CoinGecko Pro / Analyst Onchain API using the entered key or effective saved key.
  // Never saves anything and never returns the key.
  app.post('/v1/admin/integrations/coingecko/test', testOpts, async (req, reply) => {
    const body = CoinGeckoTestBody.safeParse(req.body ?? {});
    if (!body.success) return bad(reply);
    const effective = effectiveIntegrations(await rows(), env).coingecko;
    const apiKey = body.data.apiKey ?? effective.apiKey.value;
    const rawBase = (body.data.baseUrl || effective.baseUrl.value || COINGECKO_ONCHAIN_DEFAULT_URL).replace(/\/$/, '');
    const baseUrl = rawBase === 'https://pro-api.coingecko.com' ? `${rawBase}/api/v3/onchain` : rawBase;
    if (!apiKey) return bad(reply, 'COINGECKO_KEY_REQUIRED');
    const started = Date.now();
    try {
      const res = await (deps.fetch ?? fetch)(`${baseUrl}/networks/solana/new_pools?page=1`, {
        headers: { accept: 'application/json', 'x-cg-pro-api-key': apiKey },
        signal: AbortSignal.timeout(10_000),
      });
      const latencyMs = Date.now() - started;
      if (res.status === 401 || res.status === 403) return reply.code(502).send({ error: 'COINGECKO_UNAUTHORIZED', status: res.status, latencyMs });
      if (res.status === 429) return reply.code(502).send({ error: 'COINGECKO_RATE_LIMITED', status: res.status, latencyMs });
      if (!res.ok) return reply.code(502).send({ error: 'COINGECKO_TEST_FAILED', status: res.status, latencyMs });
      const json = await res.json().catch(() => null) as { data?: unknown } | null;
      if (!json || !Array.isArray(json.data)) return reply.code(502).send({ error: 'COINGECKO_TEST_FAILED', latencyMs });
      await db.auditLog.create({ data: { userId: req.userId!, action: 'integration.coingecko_tested', detail: { baseUrl, latencyMs } } });
      return { ok: true, latencyMs, pools: json.data.length };
    } catch {
      return reply.code(502).send({ error: 'COINGECKO_TEST_FAILED', latencyMs: Date.now() - started });
    }
  });

  // Probes the OpenAI-compatible AI provider using the entered values or effective saved settings.
  // Never saves anything, never echoes the provider error body, and never returns the key.
  app.post('/v1/admin/integrations/ai/test', testOpts, async (req, reply) => {
    const body = AiTestBody.safeParse(req.body ?? {});
    if (!body.success) return bad(reply);
    const effective = effectiveIntegrations(await rows(), env).ai;
    const apiKey = body.data.apiKey ?? effective.apiKey.value;
    if (!apiKey) return bad(reply, 'AI_KEY_REQUIRED');
    const baseUrl = (body.data.baseUrl || effective.baseUrl.value || AI_DEFAULT_BASE_URL).trim();
    const requestStyle = body.data.requestStyle ?? effective.requestStyle.value;
    const model = body.data.model ?? (await loadAiConfig(db)).fastModel;
    const started = Date.now();
    try {
      const provider = new OpenAiCompatibleProvider({ apiKey, baseUrl, requestStyle, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
      await provider.complete({
        model,
        system: 'You are a health check.',
        user: 'Reply with OK.',
        temperature: 0,
        maxTokens: 16,
        timeoutMs: 12_000,
        sessionId: 'admin-ai-test',
      });
      const latencyMs = Date.now() - started;
      await db.auditLog.create({ data: { userId: req.userId!, action: 'integration.ai_tested', detail: { baseUrl, model, latencyMs } } });
      return { ok: true, latencyMs, model };
    } catch (err) {
      const detail = err instanceof LlmError ? err.message : 'Model request failed';
      return reply.code(502).send({ error: 'AI_TEST_FAILED', detail, model, latencyMs: Date.now() - started });
    }
  });
}
