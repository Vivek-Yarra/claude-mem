import { describe, it, expect } from 'bun:test';
import {
  shouldRunPeriodicOrphanScan,
  createOrphanScanPacingState,
  ORPHAN_SCAN_SAFETY_INTERVAL_MS,
  type OrphanScanPacingState,
} from '../../src/services/worker/http/routes/SessionRoutes.js';

const T0 = 1_000_000;
const MIN = 60_000;

function state(over: Partial<OrphanScanPacingState> = {}): OrphanScanPacingState {
  return { ...createOrphanScanPacingState(), ...over };
}

describe('shouldRunPeriodicOrphanScan', () => {
  it('runs the first round (startup not yet run)', () => {
    expect(shouldRunPeriodicOrphanScan(state(), T0)).toBe(true);
  });

  it('skips a tick right after an idle round', () => {
    const s = state({ hasRun: true, lastRoundAt: T0, lastScheduled: 0 });
    expect(shouldRunPeriodicOrphanScan(s, T0 + MIN)).toBe(false);
  });

  it('runs when a cooldown went from withholding to not withholding', () => {
    const s = state({ hasRun: true, lastRoundAt: T0, wasWithholding: true, withholdingNow: false });
    expect(shouldRunPeriodicOrphanScan(s, T0 + MIN)).toBe(true);
  });

  it('never runs while a cooldown is withholding', () => {
    const s = state({ hasRun: true, lastRoundAt: T0, wasWithholding: true, withholdingNow: true });
    expect(shouldRunPeriodicOrphanScan(s, T0 + 10 * ORPHAN_SCAN_SAFETY_INTERVAL_MS)).toBe(false);
  });

  it('runs the next tick after a productive round', () => {
    const s = state({ hasRun: true, lastRoundAt: T0, lastScheduled: 3 });
    expect(shouldRunPeriodicOrphanScan(s, T0 + MIN)).toBe(true);
  });

  it('runs once the safety interval has passed', () => {
    const s = state({ hasRun: true, lastRoundAt: T0 });
    expect(shouldRunPeriodicOrphanScan(s, T0 + ORPHAN_SCAN_SAFETY_INTERVAL_MS - 1)).toBe(false);
    expect(shouldRunPeriodicOrphanScan(s, T0 + ORPHAN_SCAN_SAFETY_INTERVAL_MS)).toBe(true);
  });

  it('defaults the safety interval to 30 minutes', () => {
    expect(ORPHAN_SCAN_SAFETY_INTERVAL_MS).toBe(30 * MIN);
  });
});
