import type { Redis } from 'ioredis';

/** One pipeline process per role at a time. Keys are also what an operator can inspect. */
export const WORKER_LOCK_KEY = 'narra:pipeline:worker';
export const WORKER_LOCK_TTL_MS = 90_000;

export function workerLockKeyForRole(role: 'all' | 'ingest' | 'signal' | 'compute'): string {
  return role === 'all' ? WORKER_LOCK_KEY : `${WORKER_LOCK_KEY}:${role}`;
}

export interface WorkerLock {
  release(): Promise<void>;
}

const releaseScript = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end`;
const renewScript = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end`;

/**
 * Claims a single-pipeline-worker slot (scoped by lockKey when running split roles). Two processes
 * sharing a queue double-consume jobs, and Telegram delivery has no per-chat cursor lock, so a second
 * process could send the same alert twice. The claim carries a lease, so a crashed process never needs
 * manual cleanup; a stalled process that loses its lease is reported through `onLost` so it can stop
 * instead of running beside a new one.
 */
export async function acquireWorkerLock(
  redis: Redis,
  owner: string,
  ttlMs = WORKER_LOCK_TTL_MS,
  onLost?: () => void,
  lockKey = WORKER_LOCK_KEY,
): Promise<WorkerLock | null> {
  const claimed = await redis.set(lockKey, owner, 'PX', ttlMs, 'NX');
  if (claimed !== 'OK') return null;
  let lost = false;
  const lose = () => {
    if (lost) return;
    lost = true;
    clearInterval(timer);
    onLost?.();
  };
  const timer = setInterval(() => {
    redis.eval(renewScript, 1, lockKey, owner, String(ttlMs))
      .then((reply) => { if (Number(reply) !== 1) lose(); })
      // A network error is not proof of loss. Keep the lease flag and retry on the next tick.
      .catch(() => {});
  }, Math.max(1_000, Math.floor(ttlMs / 3)));
  timer.unref();
  return {
    async release() {
      lost = true;
      clearInterval(timer);
      // Only the owner may delete the key; a new worker's lease must survive a late shutdown.
      await redis.eval(releaseScript, 1, lockKey, owner).catch(() => 0);
    },
  };
}
