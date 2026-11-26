import { describe, it, expect } from 'bun:test';
import { reclaimReasonProvesOrphanedPort } from '../../src/shared/worker-utils.js';

describe('reclaimReasonProvesOrphanedPort', () => {
  it.each(['owner-identity-mismatch', 'no-chroma-descendants', 'kill-failed', 'still-bound'])(
    '%s proves a dead or foreign owner',
    (reason) => expect(reclaimReasonProvesOrphanedPort(reason)).toBe(true),
  );

  it.each(['owner-alive', 'owner-booting', 'owner-responding', 'owner-progressing'])(
    '%s means our own busy worker, not an orphan',
    (reason) => expect(reclaimReasonProvesOrphanedPort(reason)).toBe(false),
  );

  it.each(['out-of-budget', 'table-unreadable', 'netstat-unreadable', 'not-supported', 'no-listener', undefined, 'future-reason'])(
    '%s is not proof of an orphan',
    (reason) => expect(reclaimReasonProvesOrphanedPort(reason as string | undefined)).toBe(false),
  );
});
