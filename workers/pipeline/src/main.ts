/**
 * Worker bootstrap. Reads and writes Postgres through Prisma.
 * This process cannot sign or send transactions and does NOT consume the execution queue (workers/executor does).
 * Set a Helius RPC URL in the environment or on the admin page to enable real balances for the fan-out and portfolio snapshots. Without it the chain ports throw and real-wallet users are skipped.
 */
import { Worker } from 'bullmq';
import { publishWalletResearch, measureWalletResearch } from './walletResearch';
import { refreshResearchHistory } from './walletResearchHistory';
import { intakeEmergingWallets, reactivateProvenWallets } from './walletCandidateIntake';
import {combinedMetadataSource,jupiterMetadataSource} from './tokenMetadata';
import { createPrisma } from '@narra/database';
import { AiScreeningJobSchema, QUEUE_NAMES, SwapEventSchema, TokenDiscoveryJobSchema, TradeEvidenceJobSchema, WyntraxHoldingsJobSchema, WyntraxMembershipEventSchema, createQueues, createRedis } from '@narra/queue';
import { HeliusWebhooks, JupiterClient } from '@narra/solana';
import { runTregJob } from './tregJob';
import { trackEarlyRadarOutcomes } from './earlyRadarTracking';
import { DexScreenerSource, GeckoTerminalSource } from '@narra/market-data';
import { aiProviderFromEnv } from '@narra/ai';
import { makeWalletEventStore, processWalletEvent, ingestNarratives, makeChainPorts, refreshMarketData, refreshTradeEvidence, processScreeningJob, runAiAnalysis, recomputeWalletIntelligence, resolveTokens, synthesizeSignalOpportunities, attributeNarrativeMentions, scanSocialTokens, monitorPositions, syncWalletWebhooks, webhookKeyHash, ingestWalletFunding, rebuildFundingGraph, scanEarlyBuyers, discoverCandidates, discoverTokenWallets, expirePendingConfirmations, fanOutEntries, fanOutExits, writePortfolioSnapshots, trackOutcomes, dispatchAlerts, publishNewEvents, createHeliusRuntime, type ChainPorts, type WalletEventDeps } from './index';
import { assertEnv } from '@narra/shared';
import { makeDeveloperHoldingSource } from './developerHoldings';
import { makeRadarSafetySource } from './radarSafetyEvidence';
import { makeLaunchEvidenceSource } from './launchEvidence';
import { makeTradeabilitySource } from './tradeabilityEvidence';
import { deliverEarlyRadarTelegram, telegramConfigFromSettings, TelegramBotApiTransport } from './telegram';
import { coingeckoConfigFromSettings, tregConfigFromSettings } from './integrationSettings';
import {
  coingeckoWalletSourceFromSettings,
  refreshCoinGeckoBalances,
  refreshCoinGeckoTransfers,
  refreshCoinGeckoWalletTrades,
} from './walletCoinGecko';
import {refreshRadarHolders} from './holderFallback';
import {deliverTelegramFeedHealth} from './telegramHealth';
import { syncWyntraxHoldings } from './wyntraxHoldings';
import { deliverWyntraxMembership } from './wyntraxMembership';
import { acquireWorkerLock, WORKER_LOCK_KEY } from './workerLock';

// First, before any connection is opened: stop with a clear list of what is wrong. Messages never contain a value.
assertEnv('worker', process.env, console, undefined, { runtimeHelius: true });

const WORKER_LOCK_TTL_MS = 90_000;

async function main(): Promise<void> {
  const connection = createRedis();
  // Two pipeline processes would double-consume every queue, and Telegram delivery has no
  // per-chat cursor lock, so a second process could send the same alert twice.
  const lock = await acquireWorkerLock(connection, `${process.pid}:${Date.now()}`, WORKER_LOCK_TTL_MS, () => {
    console.error(JSON.stringify({msg:'worker_lock_lost',detail:'pipeline lease expired, was removed, or changed owner'}));
    process.exit(1);
  });
  if (!lock) {
    // The lease value is the owning pid and start time, so an operator can tell a crashed
    // process from a deliberate one without opening Redis.
    const [holder, ttlMs] = await Promise.all([connection.get(WORKER_LOCK_KEY), connection.pttl(WORKER_LOCK_KEY)]);
    console.error(JSON.stringify({ msg: 'worker_already_running', detail: 'stop the other pipeline worker before starting this one', holder, ttlMs }));
    connection.disconnect();
    process.exit(1);
  }
  const queues = createQueues(connection);
  const db = createPrisma();
  // Admin-managed Helius settings, re-read every few seconds. No restart is needed
  // after a save; every job builds its clients from the current endpoint pools.
  const helius = createHeliusRuntime(db);
  const startup = await helius.read();
  if (startup.invalid.length) console.warn(`ignoring invalid stored Helius settings: ${startup.invalid.join(', ')}`);
  console.log(`helius: ${startup.rpcUrls.value.length} primary, ${startup.rpcFallbackUrls.value.length} fallback, ${startup.holderRpcUrls.value.length} holder endpoint(s)`);
  const jupiter = new JupiterClient({ apiKey: process.env.JUPITER_API_KEY });
  const chainFor = async (): Promise<ChainPorts | null> => {
    const rpc = await helius.rpc();
    return rpc ? makeChainPorts({ db, rpc, jupiter }) : null;
  };

  const walletStore = makeWalletEventStore(db);
  const walletDeps: WalletEventDeps = { ...walletStore, enqueueAiScreening: (j) => queues.enqueueAiScreening(j) };

  // Integrations are admin-managed (with the environment as fallback) and read again on every job. The startup read
  // still fails fast on an invalid environment configuration, exactly as the env-only reader did.
  const startupTreg = await tregConfigFromSettings(db);
  if (!startupTreg) console.log('narrative ingestion off: enable Treg on the admin page or set TREG_NARRATIVE_ENABLED and TREG_TOKEN');
  else console.log(`narrative ingestion on: ${startupTreg.config.platforms.join(', ')} · ${startupTreg.config.topics.length} topics`);
  const startupTelegram = await telegramConfigFromSettings(db);
  if (!startupTelegram) console.log('telegram delivery off: set the bot token and group chat on the admin page or in TELEGRAM_*');
  else console.log(`telegram delivery on: chat ${startupTelegram.chatId}`);

  // Market data comes from free public APIs by default, or CoinGecko Analyst Pro Onchain API when enabled in Admin.
  // With MARKET_DATA_ENABLED=false, no prices, holders or risk rows are written, so token resolution ranks nothing (fail closed).
  const marketEnabled = process.env.MARKET_DATA_ENABLED !== 'false';
  const freeGecko = new GeckoTerminalSource({ baseUrl: process.env.GECKOTERMINAL_BASE_URL });
  let cachedProGecko: { key: string; source: GeckoTerminalSource; maxInfoCallsPerRun: number } | null = null;
  const geckoFor = async (): Promise<{ source: GeckoTerminalSource; maxInfoCalls?: number }> => {
    const cg = await coingeckoConfigFromSettings(db).catch(() => null);
    if (!cg) return { source: freeGecko };
    const cacheKey = `${cg.apiKey}|${cg.baseUrl}|${cg.minIntervalMs}`;
    if (cachedProGecko?.key !== cacheKey) {
      cachedProGecko = {
        key: cacheKey,
        source: new GeckoTerminalSource({ apiKey: cg.apiKey, baseUrl: cg.baseUrl, minIntervalMs: cg.minIntervalMs }),
        maxInfoCallsPerRun: cg.maxInfoCallsPerRun,
      };
    } else {
      cachedProGecko.maxInfoCallsPerRun = cg.maxInfoCallsPerRun;
    }
    return { source: cachedProGecko.source, maxInfoCalls: cachedProGecko.maxInfoCallsPerRun };
  };
  const quotes = new DexScreenerSource({ baseUrl: process.env.DEXSCREENER_BASE_URL });
  const marketDepsFor = async () => {
    if (!marketEnabled) return null;
    const [metadata, rpc, holderFallback, geckoCfg] = await Promise.all([
      helius.metadataSource().then((m) => combinedMetadataSource(m, jupiterMetadataSource())),
      helius.rpc(15_000),
      helius.holderSource(),
      geckoFor(),
    ]);
    return {
      holderFallback, metadata, quotes, info: geckoCfg.source, launches: geckoCfg.source,
      developerHoldings: rpc ? makeDeveloperHoldingSource(db, rpc) : null,
      launchEvidence: rpc ? makeLaunchEvidenceSource(db, rpc) : null,
      maxInfoCalls: geckoCfg.maxInfoCalls,
    };
  };
  // Bounded public RugCheck lookups for early-radar candidates only. Missing/failed data stays UNKNOWN.
  const radarSafety = marketEnabled ? makeRadarSafetySource(db) : null;
  const tradeability = makeTradeabilitySource(db);
  if (tradeability) console.log('radar tradeability evidence on: jupiter, $50 USDC quote');
  if (radarSafety) console.log(`radar safety evidence on: rugcheck, max ${process.env.RADAR_SAFETY_EVIDENCE_MAX_PER_RUN ?? '3'} lookups per run`);
  if (marketEnabled) console.log('radar launch evidence on: bounded Helius launch scan, 2 candidates per run');

  // Telegram is a delivery layer for global research alerts only. It is off unless the admin page (or env) enables it.
  // The worker never reads user-owned alerts and cannot place orders or touch a position.

  // Wallet jobs. History scans need an RPC URL. Webhook sync needs the Helius API key, the public webhook URL and the shared secret.
  // Each job does nothing when its inputs are missing, and none of them can trade.
  // $WYNTRAX holding checks write local entitlements. The optional outbound notification keeps Wyntrax membership in sync.
  const membershipWebhook = process.env.WYNTRAX_MEMBERSHIP_WEBHOOK_URL && process.env.WYNTRAX_MEMBERSHIP_WEBHOOK_SECRET
    ? { url: process.env.WYNTRAX_MEMBERSHIP_WEBHOOK_URL, secret: process.env.WYNTRAX_MEMBERSHIP_WEBHOOK_SECRET }
    : null;
  if (!startup.ready.rpc) console.log('no Helius RPC URL: $WYNTRAX holding checks are off');
  else if (!membershipWebhook) console.log('$WYNTRAX holding checks on; outbound membership webhook off');
  else console.log('$WYNTRAX holding checks on; outbound membership webhook on');
  if (!startup.ready.rpc) console.log('no Helius RPC URL: wallet funding and discovery scans are off');
  if (!startup.ready.webhook) console.log('wallet webhook sync is off: set the Helius API key, webhook URL and webhook secret on the admin page or in the environment');

  // With no key the AI jobs skip. Nothing else depends on them, and nothing trades on their absence.
  const llm = aiProviderFromEnv();
  if (!llm) console.log('no AI provider configured');

  // Registering the repeating jobs. Done in an async block because this file runs as CommonJS under tsx, which has no top-level await.
  const scheduled = (async () => {
    await queues.scheduleWalletIntelligence();
    await queues.scheduleAiAnalysis();
    await queues.scheduleNarrativeIngestion(startupTreg?.config.intervalMs);
    await queues.scheduleTokenResolution();
    await queues.scheduleMarketData();
    await queues.scheduleHolderRefresh();
    await queues.scheduleWalletSync();
    await queues.schedulePositionMonitor();
    await queues.scheduleWalletFunding();
    await queues.scheduleWalletDiscovery();
    await queues.scheduleEntryFanOut();
    await queues.scheduleExitFanOut();
    await queues.schedulePortfolioSnapshots();
    await queues.scheduleOutcomeTracking();
    await queues.scheduleNotificationDispatch();
    await queues.scheduleRealtimePublish();
    // Always scheduled. The job checks the current admin settings and does nothing when delivery is off.
    await queues.scheduleTelegramDelivery();
    // Always scheduled. The job checks the current admin settings and does nothing when
    // no RPC is configured, so adding a key later does not need a restart.
    await queues.scheduleWyntraxHoldings();
  })();
  scheduled.then(() => console.log('schedules registered'), (e) => { console.error('could not register schedules:', e instanceof Error ? e.message : e); process.exit(1); });
  // Ask for a webhook sync now; the job reads the current settings. After an admin
  // secret change this updates the remote webhook without waiting for the next run.
  await queues.requestWalletSync().catch((e) => console.error('could not enqueue the initial webhook sync:', e instanceof Error ? e.message : e));

  const workers = [
    new Worker(QUEUE_NAMES.walletEvents, (j) => processWalletEvent(SwapEventSchema.parse(j.data), walletDeps), { connection, concurrency: 8 }),
    // One recompute at a time: it rewrites profiles, clusters and consensus together.
    new Worker(QUEUE_NAMES.walletIntelligence, async () => {
      const research = process.env.SMART_MONEY_RESEARCH_ENABLED === 'true';
      const [apiPool, heliusSettings, cgWallet] = await Promise.all([
        helius.apiPool(),
        helius.read(),
        coingeckoWalletSourceFromSettings(db).catch(() => null),
      ]);
      const historyEnabled = process.env.SMART_MONEY_HISTORY_ENABLED === 'true', providerConfigured = !!apiPool || !!cgWallet;
      const intake = historyEnabled && providerConfigured
        ? await intakeEmergingWallets(db, undefined, { cgPnlSource: cgWallet }).catch((e) => { console.error('wallet_intake_failed:', e instanceof Error ? e.message : e); return null; })
        : null;
      const reactivation = historyEnabled && providerConfigured
        ? await reactivateProvenWallets(db).catch((e) => { console.error('wallet_reactivation_failed:', e instanceof Error ? e.message : e); return null; })
        : null;
      if (intake?.added || reactivation?.reactivated) await queues.requestWalletSync().catch(() => {});
      const historyOpts = heliusSettings.plan.value === 'developer' ? { maxPages: 6, walletsPerKey: 5 } : undefined;
      const history = historyEnabled && apiPool
        ? await refreshResearchHistory(db, apiPool, undefined, undefined, historyOpts).catch((e) => { console.error('wallet_history_failed:', e instanceof Error ? e.message : e); return null; })
        : null;
      const cgTrades = historyEnabled && cgWallet
        ? await refreshCoinGeckoWalletTrades(db, cgWallet).catch((e) => { console.error('wallet_cg_trades_failed:', e instanceof Error ? e.message : e); return null; })
        : null;
      const cgTransfers = historyEnabled && cgWallet
        ? await refreshCoinGeckoTransfers(db, cgWallet).catch((e) => { console.error('wallet_cg_transfers_failed:', e instanceof Error ? e.message : e); return null; })
        : null;
      const cgBalances = historyEnabled && cgWallet
        ? await refreshCoinGeckoBalances(db, cgWallet).catch((e) => { console.error('wallet_cg_balances_failed:', e instanceof Error ? e.message : e); return null; })
        : null;
      const intelligence = await recomputeWalletIntelligence(db);
      const pipeline = { checkedAt: new Date().toISOString(), historyEnabled, providerConfigured, intakeAdded: intake?.added ?? 0,
        intakeReactivated: reactivation?.reactivated ?? 0, intakeEvicted: reactivation?.evicted ?? 0,
        scanned: (history?.scanned ?? 0) + (cgTrades?.scannedWallets ?? 0), failures: (history?.failures ?? 0) + (cgTrades?.failures ?? 0),
        coingecko: cgWallet ? { tradesCreated: cgTrades?.createdTrades ?? 0, transfersScanned: cgTransfers?.scannedWallets ?? 0, balancesScanned: cgBalances?.scannedWallets ?? 0 } : null,
        intelligence: { readPages:intelligence.readPages,loadMs:intelligence.loadMs,computeMs:intelligence.computeMs,publishMs:intelligence.publishMs,publicationOperations:intelligence.publicationOperations,tradesUsed:intelligence.tradesUsed } };
      await db.systemSetting.upsert({ where: { key: 'wallet.evaluation.pipeline' }, create: { key: 'wallet.evaluation.pipeline', value: pipeline }, update: { value: pipeline } });
      console.log(JSON.stringify({msg:'wallet_intelligence_complete',...pipeline.intelligence}));
      const researchOut = research
        ? await publishWalletResearch(db).catch((e) => { console.error('wallet_research_publish_failed:', e instanceof Error ? e.message : e); return 'error'; })
        : 'disabled';
      return JSON.stringify({ ...intelligence, history, cgTrades, cgTransfers, cgBalances, reactivation, research: researchOut });
    }, { connection, concurrency: 1, lockDuration: 180_000 }),
    // Position monitor: recommends exits and raises alerts. It never closes a position or places an order. The AI review is optional.
    new Worker(QUEUE_NAMES.positionMonitor, async () => JSON.stringify(await monitorPositions(db, { llm })), { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.aiAnalysis, async () => {
      const refreshEvidence = async (mint: string) => {
        const deps = await marketDepsFor();
        return deps ? refreshTradeEvidence(db, deps, mint, new Date()).catch(() => null) : null;
      };
      return JSON.stringify(await runAiAnalysis(db, { llm, refreshEvidence }));
    }, { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.aiScreening, async (j) => {
      const refreshEvidence = async (mint: string) => {
        const deps = await marketDepsFor();
        return deps ? refreshTradeEvidence(db, deps, mint, new Date()).catch(() => null) : null;
      };
      return JSON.stringify(await processScreeningJob(db, { llm, refreshEvidence }, AiScreeningJobSchema.parse(j.data)));
    }, { connection, concurrency: 2 }),
    new Worker(QUEUE_NAMES.tokenResolution, async () => {
      const deps = await marketDepsFor();
      let mentionLinks: unknown = 'mention links failed';
      let resolution: Awaited<ReturnType<typeof resolveTokens>> | { resolution: string } = { resolution: 'token resolution failed' };
      let resolveError: unknown = null;

      try {
        mentionLinks = await attributeNarrativeMentions(db);
      } catch (err) {
        console.error('[token-resolution] attributeNarrativeMentions failed:', err);
      }

      try {
        resolution = await resolveTokens(db, undefined, { safety: radarSafety, tradeability, launchEvidence: deps?.launchEvidence ?? null });
      } catch (err) {
        resolveError = err;
        console.error('[token-resolution] resolveTokens failed:', err);
      }

      const social = await scanSocialTokens(db, { quotes: deps?.quotes ?? null, safety: radarSafety, tradeability, launchEvidence: deps?.launchEvidence ?? null }).catch((err) => {
        console.error('[token-resolution] scanSocialTokens failed:', err);
        return 'social scan failed';
      });
      const signals = await synthesizeSignalOpportunities(db, new Date(), { onOpportunityCreated: (mint) => queues.enqueueTradeEvidenceRefresh(mint) }).catch((err) => {
        console.error('[token-resolution] synthesizeSignalOpportunities failed:', err);
        return 'signal opportunities failed';
      });

      if (resolveError) throw resolveError;
      return JSON.stringify({
        mentionLinks,
        ...resolution,
        social,
        signals,
      });
    }, { connection, concurrency: 1, lockDuration: 180_000 }),
    // One refresh at a time: the sources are rate limited per process.
    new Worker(QUEUE_NAMES.marketData, async () => {
      const deps = await marketDepsFor();
      if (!deps) return 'disabled';
      const settings = await helius.read();
      const holderBudget = settings.plan.value === 'developer' && !process.env.HOLDER_RPC_FALLBACK_PER_RUN
        ? { perRun: 8, deadlineMs: 30_000 }
        : undefined;
      return JSON.stringify(await refreshMarketData(db, deps, undefined, {
        ...(deps.maxInfoCalls ? { maxInfoCalls: deps.maxInfoCalls } : {}),
        ...(holderBudget ? { holderFallback: holderBudget } : {}),
      }));
    }, { connection, concurrency: 1, lockDuration: 180_000 }),
    // Radar-cohort holders need a 60-minute gate, but the market run is already close to its
    // 5-minute schedule. Refresh a few cohort tokens a minute instead of lengthening that run.
    new Worker(QUEUE_NAMES.holderRefresh, async () => {
      const [deps, settings] = await Promise.all([marketDepsFor(), helius.read()]);
      const source = deps?.holderFallback ?? null;
      if (!source) return 'disabled';
      const cohortOpts = settings.plan.value === 'developer' && !process.env.HOLDER_RPC_COHORT_PER_RUN
        ? { perRun: 8, deadlineMs: 30_000 }
        : undefined;
      const summary = await refreshRadarHolders(db, source, undefined, cohortOpts);
      console.log(JSON.stringify({ msg: 'holder_refresh_complete', ...summary }));
      return JSON.stringify(summary);
    }, { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.walletSync, async () => {
      const current = await helius.read();
      if (!(current.apiKeys.value.length && current.webhookUrl.value && current.webhookSecret.value)) return 'not configured';
      const clients = current.apiKeys.value.map((apiKey) => ({ keyHash: webhookKeyHash(apiKey), client: new HeliusWebhooks({ apiKey }) }));
      return JSON.stringify(await syncWalletWebhooks(db, clients, { webhookUrl: current.webhookUrl.value, authHeader: current.webhookSecret.value }));
    }, { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.walletFunding, async () => {
      const rpc = await helius.rpc(15_000);
      const ingest = rpc ? await ingestWalletFunding(db, rpc) : null;
      return JSON.stringify({ ingest, graph: await rebuildFundingGraph(db) });
    }, { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.walletDiscovery, async () => {
      const tiers = await helius.rpcTiers(15_000);
      if (!tiers.primary) return 'needs a Helius RPC URL';
      const now = new Date();
      return JSON.stringify({ scan: await scanEarlyBuyers(db, tiers.primary, now, { fallbackRpc: tiers.fallback ?? undefined }), discovery: await discoverCandidates(db, now, { holdings: tiers.primary }) });
    }, { connection, concurrency: 1 }),
    // User-requested, token-scoped discovery. It adds provisional wallets and bounded recent history, then asks for a webhook sync.
    new Worker(QUEUE_NAMES.tokenDiscovery, async (job) => {
      const { mint } = TokenDiscoveryJobSchema.parse(job.data);
      const token = await db.token.findUnique({ where: { mint }, select: { id: true, mint: true, symbol: true, blacklisted: true } });
      if (!token || token.blacklisted) return 'token not found';
      const summary = await discoverTokenWallets(db, { tokenId: token.id, mint: token.mint, symbol: token.symbol, apiKeyPool: await helius.apiPool() });
      if (summary.newWallets > 0) await queues.requestWalletSync();
      return JSON.stringify(summary);
    }, { connection, concurrency: 1 }),
    // Fast-lane evidence refresh for tokens opened in Trade with stale or missing buy evidence.
    new Worker(QUEUE_NAMES.tradeEvidence, async (job) => {
      const { mint } = TradeEvidenceJobSchema.parse(job.data);
      const deps = await marketDepsFor();
      if (!deps) return 'disabled';
      return JSON.stringify(await refreshTradeEvidence(db, deps, mint, new Date()));
    }, { connection, concurrency: 3 }),
    new Worker(QUEUE_NAMES.narrativeIngestion, async (job) => {
      let integration: Awaited<ReturnType<typeof tregConfigFromSettings>>;
      try {
        integration = await tregConfigFromSettings(db);
      } catch (error) {
        // A stored-but-invalid credential fails closed and is visible in the queue result without leaking a value.
        return JSON.stringify({ skipped: 'invalid', code: error instanceof Error ? error.message : 'INVALID_TREG_CONFIG' });
      }
      if (!integration) return 'disabled';
      return runTregJob(db, integration.config, job, { token: integration.token, ...(integration.org ? { org: integration.org } : {}) });
    }, { connection, concurrency: 1 }),
    // Fan-out only creates jobs. It cannot trade, and neither can the jobs: with no Executor they end as a paper fill, a pending confirmation, a log row, a dry run or execution_disabled.
    new Worker(QUEUE_NAMES.entryFanOut, async () => {
      const expired = await expirePendingConfirmations(db, new Date());
      return JSON.stringify({ expired, ...(await fanOutEntries(db, { chain: await chainFor(), enqueue: (j) => queues.enqueueExecution(j) })) });
    }, { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.exitFanOut, async () => JSON.stringify(await fanOutExits(db, { enqueue: (j) => queues.enqueueExecution(j) })), { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.outcomeTracking, async () => JSON.stringify({decisions:await trackOutcomes(db),earlyRadar:await trackEarlyRadarOutcomes(db),walletResearch:process.env.SMART_MONEY_RESEARCH_ENABLED==='true'?await measureWalletResearch(db):'disabled'}), { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.portfolioSnapshots, async () => JSON.stringify(await writePortfolioSnapshots(db, { chain: await chainFor() })), { connection, concurrency: 1 }),
    // Alerts to per-user notifications. Idempotent and safe to run on several workers at once.
    new Worker(QUEUE_NAMES.notificationDispatch, async () => JSON.stringify(await dispatchAlerts(db)), { connection, concurrency: 1 }),
    // New rows to the realtime stream. A failure here never affects the jobs that wrote the rows.
    new Worker(QUEUE_NAMES.realtimePublish, async () => JSON.stringify(await publishNewEvents(db, connection)), { connection, concurrency: 1 }),
    // Global Early Radar alerts to Telegram. Read-only delivery: no alert, order or position is written here.
    new Worker(QUEUE_NAMES.telegramDelivery, async () => {
      const config = await telegramConfigFromSettings(db).catch(() => null);
      if (!config) return 'telegram disabled';
      const transport = new TelegramBotApiTransport(config.token, config.botApiBase);
      const summary = await deliverEarlyRadarTelegram(db, {
        chatId: config.chatId, transport, dryRun: false,
        maxAgeMs: config.maxAgeMs, limit: config.limit, delayMs: config.delayMs,
        requireSafetyPass: config.allowUnknownSafety === false,
        includeAiBuy: true,
      });
      if (summary.lastError || summary.sent || summary.failed || summary.stopped) {
        console.log(JSON.stringify({
          msg: 'telegram_delivery', scanned: summary.scanned, candidates: summary.candidates,
          sent: summary.sent, stale: summary.skippedStale, failed: summary.failed,
          stopped: summary.stopped, error: summary.lastError,
        }));
      }
      if(process.env.TELEGRAM_HEALTH_NOTICES!=='false'&&!summary.sent&&!summary.failed&&!summary.stopped){
        const health=await deliverTelegramFeedHealth(db,{chatId:config.healthChatId||config.chatId,transport,dryRun:false});
        if(health.sent||health.reason==='SEND_FAILED')console.log(JSON.stringify({msg:'telegram_feed_health',...health}));
      }
      return JSON.stringify(summary);
    }, { connection, concurrency: 1 }),
    // $WYNTRAX holding discovery. It can grant paid access locally and enqueue an outbound Wyntrax membership event.
    new Worker(QUEUE_NAMES.wyntraxHoldings, async (job) => {
      const rpc = await helius.rpc(15_000);
      if (!rpc) return 'needs a Helius RPC URL';
      const { userId } = WyntraxHoldingsJobSchema.parse(job.data);
      return JSON.stringify(await syncWyntraxHoldings({
        db, rpc, now: () => new Date(), enqueue: event => queues.enqueueWyntraxMembership(event),
      }, { userId }));
    }, { connection, concurrency: 1 }),
    // Delivery only. The payload is validated again here, and a missing receiver is a completed no-op.
    new Worker(QUEUE_NAMES.wyntraxMembership, async (job) => {
      const event = WyntraxMembershipEventSchema.parse(job.data);
      if (!membershipWebhook) return 'not configured';
      return deliverWyntraxMembership(event, membershipWebhook);
    }, { connection, concurrency: 2 }),
    // The execution queue is consumed by workers/executor, a separate process, since B5a. This process only enqueues.
  ];
  for (const w of workers) w.on('failed', (job, err) => console.error(JSON.stringify({ msg: 'job_failed', queue: w.name, id: job?.id, err: err.message })));

  const shutdown = async () => { await Promise.all(workers.map((w) => w.close())); await queues.close(); await lock.release(); connection.disconnect(); await db.$disconnect(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  console.log('workers started');
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
