import { describe, expect, it } from 'vitest';
import { QUEUE_NAMES } from '@narra/queue';
import {
  AUTOMATION_QUEUES,
  SPLIT_WORKER_ROLES,
  WORKER_ROLE_QUEUES,
  conflictLockKeys,
  parseWorkerRole,
  roleIncludesQueue,
} from './workerRoles';
import { WORKER_LOCK_KEY, workerLockKeyForRole } from './workerLock';

describe('workerRoles', () => {
  it('assigns every pipeline queue to exactly one split role (excluding execution)', () => {
    const seen = new Map<string, string>();
    for (const role of SPLIT_WORKER_ROLES) {
      for (const q of WORKER_ROLE_QUEUES[role]) {
        expect(seen.has(q), `queue ${q} assigned to both ${seen.get(q)} and ${role}`).toBe(false);
        seen.set(q, role);
      }
    }
    for (const q of Object.values(QUEUE_NAMES)) {
      if (q === QUEUE_NAMES.execution) {
        expect(seen.has(q)).toBe(false);
      } else {
        expect(seen.has(q), `queue ${q} missing from WORKER_ROLE_QUEUES`).toBe(true);
      }
    }
  });

  it('parses CLI flag and env role safely, defaulting to all', () => {
    expect(parseWorkerRole(undefined, [])).toBe('all');
    expect(parseWorkerRole('', [])).toBe('all');
    expect(parseWorkerRole('INGEST', [])).toBe('ingest');
    expect(parseWorkerRole('ingest', ['--role=signal'])).toBe('signal');
    expect(() => parseWorkerRole('bogus', [])).toThrow(/Invalid WORKER_ROLE/);
  });

  it('gates automation queues off unless AUTOMATION_ENABLED is true', () => {
    for (const q of AUTOMATION_QUEUES) {
      expect(roleIncludesQueue('all', q, false)).toBe(false);
      expect(roleIncludesQueue('signal', q, false)).toBe(false);
      expect(roleIncludesQueue('all', q, true)).toBe(true);
      expect(roleIncludesQueue('signal', q, true)).toBe(true);
      expect(roleIncludesQueue('ingest', q, true)).toBe(false);
    }
  });

  it('uses the legacy lock key for all and detects all-vs-split conflicts', () => {
    expect(workerLockKeyForRole('all')).toBe(WORKER_LOCK_KEY);
    expect(workerLockKeyForRole('ingest')).toBe(`${WORKER_LOCK_KEY}:ingest`);
    expect(conflictLockKeys('all', workerLockKeyForRole)).toEqual([
      `${WORKER_LOCK_KEY}:ingest`,
      `${WORKER_LOCK_KEY}:signal`,
      `${WORKER_LOCK_KEY}:compute`,
    ]);
    expect(conflictLockKeys('signal', workerLockKeyForRole)).toEqual([WORKER_LOCK_KEY]);
  });
});
