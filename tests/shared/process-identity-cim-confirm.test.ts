import { afterEach, describe, expect, it } from 'bun:test';
import {
  __setWindowsTokenProbesForTesting,
  captureProcessStartToken,
  registerNativeWindowsProbes,
  hasMatchingProcessStartToken,
  isSameProcess,
  startTokenMatchesStored
} from '../../src/shared/process-identity.js';
import { verifyPidFileOwnership } from '../../src/supervisor/process-registry.js';

const STORED = '20260101120000.000000';
const NATIVE = '20260101130000.000000';
const PID = process.pid; // alive, so verifyPidFileOwnership reaches the token compare

afterEach(() => __setWindowsTokenProbesForTesting(null));

function stub(native: string, ps: string | null) {
  let psCalls = 0;
  __setWindowsTokenProbesForTesting({
    platform: 'win32',
    native: () => native,
    powershell: () => { psCalls += 1; return ps; }
  });
  return () => psCalls;
}

describe('native start-token mismatch is confirmed via CIM', () => {
  it('matches when CIM returns the stored token', () => {
    const calls = stub(NATIVE, STORED);
    expect(isSameProcess(PID, STORED)).toBe(true);
    expect(hasMatchingProcessStartToken(PID, STORED)).toBe(true);
    expect(startTokenMatchesStored(PID, STORED, NATIVE)).toBe(true);
    expect(verifyPidFileOwnership({ pid: PID, port: 1, startedAt: '', startToken: STORED })).toBe(true);
    expect(calls()).toBeGreaterThan(0);
  });

  it('is a mismatch when CIM also differs', () => {
    stub(NATIVE, '20260101140000.000000');
    expect(isSameProcess(PID, STORED)).toBe(false);
    expect(hasMatchingProcessStartToken(PID, STORED)).toBe(false);
    expect(verifyPidFileOwnership({ pid: PID, port: 1, startedAt: '', startToken: STORED })).toBe(false);
  });

  it('is a mismatch when CIM cannot answer', () => {
    stub(NATIVE, null);
    expect(isSameProcess(PID, STORED)).toBe(false);
  });

  it('does not shell out when the native token already matches', () => {
    const calls = stub(STORED, 'unused');
    expect(isSameProcess(PID, STORED)).toBe(true);
    expect(calls()).toBe(0);
  });

  it('does not retry on non-Windows platforms', () => {
    let psCalls = 0;
    __setWindowsTokenProbesForTesting({ platform: 'darwin', powershell: () => { psCalls += 1; return STORED; } });
    expect(startTokenMatchesStored(PID, STORED, NATIVE)).toBe(false);
    expect(psCalls).toBe(0);
  });
});

describe('with no native probes registered', () => {
  afterEach(() => registerNativeWindowsProbes(null));

  it('captureProcessStartToken uses the PowerShell path only', () => {
    registerNativeWindowsProbes(null);
    let psCalls = 0;
    __setWindowsTokenProbesForTesting({
      platform: 'win32',
      powershell: () => { psCalls += 1; return STORED; }
    });
    expect(captureProcessStartToken(PID)).toBe(STORED);
    expect(psCalls).toBe(1);
  });

  it('a registered native probe is preferred and PowerShell is skipped', () => {
    registerNativeWindowsProbes({ readStartToken: () => NATIVE, readProcessName: () => 'bun' });
    let psCalls = 0;
    __setWindowsTokenProbesForTesting({
      platform: 'win32',
      powershell: () => { psCalls += 1; return STORED; }
    });
    expect(captureProcessStartToken(PID)).toBe(NATIVE);
    expect(psCalls).toBe(0);
  });
});
