import { describe, it, expect } from 'bun:test';
import { spawn } from 'child_process';
import {
  formatFileTimeAsCimToken,
  captureProcessName,
  __queryWindowsCreationDateViaPowerShellForTesting
} from '../../src/shared/process-identity.js';
import {
  installNativeWindowsProbes,
  __queryWindowsCreationDateNativeForTesting,
  __queryWindowsProcessNameNativeForTesting
} from '../../src/shared/process-identity-native-windows.js';

installNativeWindowsProbes();

const EPOCH_OFFSET_SECONDS = 11_644_473_600n;
const TICKS = 10_000_000n;

/** FILETIME for a UTC instant plus extra 100 ns ticks. */
function ft(isoUtc: string, extraTicks = 0n): bigint {
  return (BigInt(Date.parse(isoUtc) / 1000) + EPOCH_OFFSET_SECONDS) * TICKS + extraTicks;
}

function withTimeZone<T>(tz: string, fn: () => T): T {
  const prev = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
}

describe('formatFileTimeAsCimToken', () => {
  it('applies an injected per-instant offset resolver, independent of TZ', () => {
    // Toy rule: +60 min from 2026-03-08T07:00:00Z onwards, else -300 (New York spring forward).
    const cut = Date.parse('2026-03-08T07:00:00Z');
    const resolver = (utcMs: number): number => (utcMs >= cut ? -240 : -300);
    expect(formatFileTimeAsCimToken(ft('2026-03-08T06:59:59Z', 5_000_009n), resolver)).toBe('20260308015959.500000');
    expect(formatFileTimeAsCimToken(ft('2026-03-08T07:00:00Z'), resolver)).toBe('20260308030000.000000');
    expect(formatFileTimeAsCimToken(ft('2026-12-31T23:59:59Z', 9_999_999n), () => 330)).toBe('20270101052959.999999');
  });

  it('formats a fixed instant in UTC', () => {
    withTimeZone('UTC', () => {
      expect(formatFileTimeAsCimToken(ft('2026-11-23T12:34:56Z', 1_234_567n))).toBe('20261123123456.123456');
    });
  });

  it('truncates to microseconds instead of rounding (live sample: ...5356968 -> .535696)', () => {
    withTimeZone('UTC', () => {
      expect(formatFileTimeAsCimToken(134399110605356968n)).toBe('20261123123740.535696');
      expect(formatFileTimeAsCimToken(ft('2026-01-01T00:00:00Z', 9_999_999n))).toBe('20260101000000.999999');
      expect(formatFileTimeAsCimToken(ft('2026-01-01T00:00:00Z', 9n))).toBe('20260101000000.000000');
      expect(formatFileTimeAsCimToken(ft('2026-01-01T00:00:00Z', 10n))).toBe('20260101000000.000001');
    });
  });

  it('uses the machine local time (fixed +05:30 zone)', () => {
    withTimeZone('Asia/Kolkata', () => {
      expect(formatFileTimeAsCimToken(134399110605356968n)).toBe('20261123180740.535696');
    });
  });

  it('resolves DST per instant across the US spring-forward boundary', () => {
    withTimeZone('America/New_York', () => {
      // 2026-03-08 07:00:00Z = 03:00 EDT (clock skipped 02:xx); 06:59:59Z = 01:59:59 EST
      expect(formatFileTimeAsCimToken(ft('2026-03-08T06:59:59Z', 5_000_009n))).toBe('20260308015959.500000');
      expect(formatFileTimeAsCimToken(ft('2026-03-08T07:00:00Z'))).toBe('20260308030000.000000');
    });
  });

  it('resolves DST per instant across the fall-back boundary', () => {
    withTimeZone('America/New_York', () => {
      // 2026-11-01: 05:59:59Z = 01:59:59 EDT, 06:00:00Z = 01:00:00 EST (repeated hour)
      expect(formatFileTimeAsCimToken(ft('2026-11-01T05:59:59Z'))).toBe('20261101015959.000000');
      expect(formatFileTimeAsCimToken(ft('2026-11-01T06:00:00Z'))).toBe('20261101010000.000000');
    });
  });
});

const isWindowsBun = process.platform === 'win32' && typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

describe.skipIf(!isWindowsBun)('Windows native probe equals PowerShell CIM', () => {
  it('start token matches for this process', () => {
    const native = __queryWindowsCreationDateNativeForTesting(process.pid);
    const cim = __queryWindowsCreationDateViaPowerShellForTesting(process.pid);
    console.log(`self native=${native} cim=${cim}`);
    expect(native).toMatch(/^\d{14}\.\d{6}$/);
    expect(native).toBe(cim);
  }, 30_000);

  it('start token ignores a TZ env var that disagrees with the Windows zone', () => {
    withTimeZone('America/Los_Angeles', () => {
      expect(__queryWindowsCreationDateNativeForTesting(process.pid)).toBe(
        __queryWindowsCreationDateViaPowerShellForTesting(process.pid)
      );
    });
  }, 30_000);

  it('start token and name match for a spawned child, and the child is "gone" after kill', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},3000)'], { stdio: 'ignore', windowsHide: true });
    const pid = child.pid!;
    try {
      const native = __queryWindowsCreationDateNativeForTesting(pid);
      const cim = __queryWindowsCreationDateViaPowerShellForTesting(pid);
      console.log(`child native=${native} cim=${cim}`);
      expect(native).toMatch(/^\d{14}\.\d{6}$/);
      expect(native).toBe(cim);
      expect(__queryWindowsProcessNameNativeForTesting(pid)).toBe('bun');
      expect(captureProcessName(pid)).toBe('bun');
    } finally {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill();
      await exited;
    }
    expect(__queryWindowsCreationDateNativeForTesting(pid)).toBeNull();
  }, 60_000);

  it('returns null for a PID that does not exist', () => {
    expect(__queryWindowsCreationDateNativeForTesting(0x7ffffff0)).toBeNull();
  });
});
