import { QUEUE_NAMES } from '@narra/queue';

export type WorkerRole = 'all' | 'ingest' | 'signal' | 'compute';
export const SPLIT_WORKER_ROLES = ['ingest', 'signal', 'compute'] as const;
export type SplitWorkerRole = (typeof SPLIT_WORKER_ROLES)[number];

/**
 * Disjoint queue ownership by workload class so running ingest, signal, and compute
 * side-by-side never double-consumes a queue and CPU-heavy recomputation cannot starve
 * fast IO ingestion or latency-sensitive alert delivery.
 */
export const WORKER_ROLE_QUEUES: Record<SplitWorkerRole, readonly string[]> = {
  ingest: [
    QUEUE_NAMES.marketData,
    QUEUE_NAMES.holderRefresh,
    QUEUE_NAMES.narrativeIngestion,
    QUEUE_NAMES.walletEvents,
    QUEUE_NAMES.walletSync,
    QUEUE_NAMES.tradeEvidence,
    QUEUE_NAMES.wyntraxHoldings,
    QUEUE_NAMES.wyntraxMembership,
  ],
  signal: [
    QUEUE_NAMES.tokenResolution,
    QUEUE_NAMES.aiAnalysis,
    QUEUE_NAMES.aiScreening,
    QUEUE_NAMES.positionMonitor,
    QUEUE_NAMES.notificationDispatch,
    QUEUE_NAMES.realtimePublish,
    QUEUE_NAMES.telegramDelivery,
    QUEUE_NAMES.entryFanOut,
    QUEUE_NAMES.exitFanOut,
  ],
  compute: [
    QUEUE_NAMES.walletIntelligence,
    QUEUE_NAMES.walletFunding,
    QUEUE_NAMES.walletDiscovery,
    QUEUE_NAMES.tokenDiscovery,
    QUEUE_NAMES.outcomeTracking,
    QUEUE_NAMES.portfolioSnapshots,
  ],
};

export const AUTOMATION_QUEUES: ReadonlySet<string> = new Set([
  QUEUE_NAMES.entryFanOut,
  QUEUE_NAMES.exitFanOut,
]);

export function parseWorkerRole(raw?: string, argv: readonly string[] = []): WorkerRole {
  const flag = argv.find((arg) => arg.startsWith('--role='))?.slice('--role='.length);
  const value = (flag ?? raw ?? 'all').trim().toLowerCase();
  if (value === '' || value === 'all') return 'all';
  if (value === 'ingest' || value === 'signal' || value === 'compute') return value;
  throw new Error(`Invalid WORKER_ROLE "${value}". Expected one of: all, ingest, signal, compute.`);
}

export function roleIncludesQueue(role: WorkerRole, queueName: string, automationEnabled: boolean): boolean {
  if (AUTOMATION_QUEUES.has(queueName) && !automationEnabled) return false;
  if (role === 'all') return true;
  return WORKER_ROLE_QUEUES[role].includes(queueName);
}

export function conflictLockKeys(role: WorkerRole, keyFor: (r: WorkerRole) => string): string[] {
  if (role === 'all') return SPLIT_WORKER_ROLES.map((r) => keyFor(r));
  return [keyFor('all')];
}
