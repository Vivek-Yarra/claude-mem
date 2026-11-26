/**
 * Process identity (start token) — the primitive that makes PID-based
 * teardown safe.
 *
 * A bare PID is not a stable handle: the OS reissues numbers, so a PID
 * recorded at snapshot time can name a completely unrelated process by the
 * time a kill is issued. Every teardown path in this codebase that holds a PID
 * across a wait therefore pairs it with a start token and revalidates before
 * signalling.
 *
 * Lives in shared/ rather than supervisor/ because src/shared/kill-process-tree.ts
 * needs it and process-registry.ts already imports THAT — putting it there
 * would close an import cycle. process-registry re-exports it, so existing
 * callers are unaffected.
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { logger } from '../utils/logger.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';

// Windows lacks a /proc-style start-time read and `ps lstart`, so under Bun we
// call kernel32 via bun:ffi (registered by the worker, see process-identity-native-windows.ts) and otherwise shell to PowerShell's CIM (wmic is
// removed on Windows 11; that fallback costs 1-5s). Cache per-pid for 5s to avoid re-shelling when the same PID
// is validated repeatedly within one spawn-decision window.
const WINDOWS_START_TOKEN_CACHE_TTL_MS = 5_000;
const windowsStartTokenCache = new Map<number, { token: string | null; capturedAtMs: number }>();

/**
 * Count of RAW platform reads (cache misses and deliberate bypasses alike).
 *
 * DELIBERATE TEST SEAM, kept after review rather than fenced. It is a
 * monotonic read-only counter: calling it cannot mutate state, change a
 * verdict, or affect any kill decision, so there is nothing for a non-test
 * caller to abuse. It exists because "isSameProcess must re-read the OS on
 * every authorization" is otherwise unobservable from outside — and that
 * property is what stops a cached verdict certifying a reused PID
 * (round 6). Removing it would delete a real gate to save zero risk.
 *
 * The double-underscore prefix marks it as non-API; nothing in src/ imports it.
 */
let rawProbeCount = 0;
export function __identityProbeCountForTesting(): number {
  return rawProbeCount;
}

/**
 * Reads a start token out of a spawnSync result, treating a missing or
 * non-string stdout as "no token" instead of dereferencing it.
 *
 * A probe that the OS kills — a timeout is the common way — comes back with an
 * absent `stdout`. `result.stdout.trim()` then throws; on Bun the engine words
 * it as "TypeError: undefined is not a function", so the probe crashes instead
 * of degrading, and on Windows that removed the PID-reuse guard the token
 * exists to provide (#4145).
 *
 * A null token is safe here: isSameProcess reads it as "proceed", strictly
 * narrower than a false match. But a probe that reports success (status 0) and
 * still hands back no usable stdout is a genuine degrade — the host silently
 * loses reuse protection — so that one case is logged above debug rather than
 * swallowed. A status-0 read with an EMPTY string is the normal "process is
 * gone" answer and stays quiet.
 */
export function startTokenFromSpawnResult(
  source: string,
  pid: number,
  result: { status: number | null; stdout?: unknown }
): string | null {
  if (result.status !== 0) return null;
  if (typeof result.stdout !== 'string') {
    logger.warn('SYSTEM', 'captureProcessStartToken: start-token probe returned no stdout', {
      pid,
      source,
      status: result.status
    });
    return null;
  }
  const trimmed = result.stdout.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const FILETIME_UNIX_EPOCH_OFFSET_SECONDS = 11_644_473_600n; // 1601-01-01 -> 1970-01-01
const FILETIME_TICKS_PER_SECOND = 10_000_000n;

/** Local-minus-UTC offset in minutes for the UTC instant `utcMs`. */
export type LocalOffsetResolver = (utcMs: number) => number;

const jsLocalOffsetMinutes: LocalOffsetResolver = (utcMs) => -new Date(utcMs).getTimezoneOffset();

/**
 * Formats a Windows FILETIME (100 ns ticks since 1601 UTC) exactly as
 * `CreationDate.ToString('yyyyMMddHHmmss.ffffff')` does in the CIM path.
 *
 * - Wall-clock fields are the machine's LOCAL time at that instant, with DST
 *   resolved per instant by `localOffsetMinutes` (default: the JS Date local
 *   conversion; the native probe passes a Windows-API resolver so the result
 *   never depends on a TZ env var, which .NET ignores but Bun honours).
 * - The sub-second part is TRUNCATED, not rounded, to microseconds: WMI stores
 *   microseconds and `ffffff` truncates. Verified against live processes
 *   (ticks ...0605356968 -> .535696). Date only has ms precision, so whole
 *   seconds go through Date and the fraction comes from the integer ticks.
 */
export function formatFileTimeAsCimToken(
  fileTime: bigint,
  localOffsetMinutes: LocalOffsetResolver = jsLocalOffsetMinutes
): string {
  const wholeSeconds = fileTime / FILETIME_TICKS_PER_SECOND;
  const subSecondTicks = fileTime % FILETIME_TICKS_PER_SECOND;
  const utcMs = Number((wholeSeconds - FILETIME_UNIX_EPOCH_OFFSET_SECONDS) * 1000n);
  const d = new Date(utcMs + localOffsetMinutes(utcMs) * 60_000);
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const micros = String(subSecondTicks / 10n).padStart(6, '0');
  return (
    String(d.getUTCFullYear()).padStart(4, '0') +
    p2(d.getUTCMonth() + 1) +
    p2(d.getUTCDate()) +
    p2(d.getUTCHours()) +
    p2(d.getUTCMinutes()) +
    p2(d.getUTCSeconds()) +
    '.' +
    micros
  );
}

/**
 * Native probe registration seam. process-identity.ts must stay free of
 * bun:ffi (it is bundled into the Node MCP server); the worker registers the
 * kernel32 readers from process-identity-native-windows.ts at startup. With
 * nothing registered every Windows read goes through PowerShell CIM.
 * `undefined` from a reader means "cannot answer, fall back".
 */
export interface NativeWindowsProbes {
  readStartToken(pid: number): string | null | undefined;
  readProcessName(pid: number): string | null | undefined;
}
let nativeProbes: NativeWindowsProbes | null = null;
export function registerNativeWindowsProbes(probes: NativeWindowsProbes | null): void {
  nativeProbes = probes;
  windowsStartTokenCache.clear();
}

function queryWindowsCreationDateNative(pid: number): string | null | undefined {
  return nativeProbes ? nativeProbes.readStartToken(pid) : undefined;
}

function queryWindowsProcessNameNative(pid: number): string | null | undefined {
  return nativeProbes ? nativeProbes.readProcessName(pid) : undefined;
}

/** Test seam: the PowerShell CIM path alone. */
export function __queryWindowsCreationDateViaPowerShellForTesting(pid: number): string | null {
  return queryWindowsCreationDatePowerShell(pid);
}


/**
 * Test-only injection for the Windows token probes. `native` replaces the
 * bun:ffi read (undefined = "cannot answer, fall back"), `powershell` replaces
 * the CIM read, `platform` replaces process.platform. Pass null to reset.
 */
interface WindowsTokenProbeOverrides {
  platform?: NodeJS.Platform;
  native?: (pid: number) => string | null | undefined;
  powershell?: (pid: number) => string | null;
}
let probeOverrides: WindowsTokenProbeOverrides | null = null;
export function __setWindowsTokenProbesForTesting(o: WindowsTokenProbeOverrides | null): void {
  probeOverrides = o;
  windowsStartTokenCache.clear();
}

function currentPlatform(): NodeJS.Platform {
  return probeOverrides?.platform ?? process.platform;
}

function readNativeCreationDate(pid: number): string | null | undefined {
  return probeOverrides?.native ? probeOverrides.native(pid) : queryWindowsCreationDateNative(pid);
}

function readPowerShellCreationDate(pid: number): string | null {
  return probeOverrides?.powershell ? probeOverrides.powershell(pid) : queryWindowsCreationDatePowerShell(pid);
}

function queryWindowsCreationDate(pid: number): string | null {
  const native = readNativeCreationDate(pid);
  if (native !== undefined) {
    rawProbeCount += 1;
    return native;
  }
  return readPowerShellCreationDate(pid);
}

/**
 * Compares a freshly read token with a stored one. On Windows, tokens already
 * on disk were written by the PowerShell CIM path, while a fresh read usually
 * comes from the native bun:ffi probe. If the two ever disagree (e.g. a local
 * UTC-offset difference between CIM and the native conversion), our own live
 * process would look like a stranger, so a native mismatch is confirmed through
 * CIM before it is believed. Only runs on mismatch; if CIM cannot answer the
 * mismatch stands (the conservative verdict for a kill decision).
 */
function startTokensMatch(pid: number, stored: string, current: string): boolean {
  if (current === stored) return true;
  if (currentPlatform() !== 'win32') return false;
  // A token that already came from PowerShell cannot be second-guessed by it.
  if (!probeOverrides?.native && nativeProbes === null) return false;
  const viaCim = readPowerShellCreationDate(pid);
  if (viaCim === stored) {
    logger.debug('SYSTEM', 'start-token: native token differed but CIM matches stored token', {
      pid,
      stored,
      native: current
    });
    return true;
  }
  return false;
}

/** Same verdict as verifyPidFileOwnership's token comparison, for callers holding a fresh token. */
export function startTokenMatchesStored(pid: number, stored: string, current: string): boolean {
  return startTokensMatch(pid, stored, current);
}

function queryWindowsCreationDatePowerShell(pid: number): string | null {
  // CreationDate is a CIM DATETIME (yyyyMMddHHmmss.ffffff±UTCoffset) that is
  // unique-enough per (pid, boot) to detect PID reuse. `-NoProfile` keeps it
  // fast; sanitizeEnv keeps the spawn-env discipline uniform (#2357/#2375).
  rawProbeCount += 1;
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter \"ProcessId=${pid}\").CreationDate.ToString('yyyyMMddHHmmss.ffffff')`
    ],
    {
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
      env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C' }
    }
  );
  return startTokenFromSpawnResult('powershell-cim', pid, result);
}

function captureWindowsStartToken(pid: number, bypassCache = false): string | null {
  if (!bypassCache) {
    const cached = windowsStartTokenCache.get(pid);
    // Our own PID cannot be reissued while we are running, so a token read for
    // it stays valid for the life of the process.
    if (cached && (pid === process.pid || Date.now() - cached.capturedAtMs < WINDOWS_START_TOKEN_CACHE_TTL_MS)) {
      return cached.token;
    }
  }

  let token: string | null = null;
  try {
    token = queryWindowsCreationDate(pid);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'captureProcessStartToken: powershell CIM lookup failed', {
      pid,
      error: error instanceof Error ? error.message : String(error)
    });
    token = null;
  }

  // A failed read of our own PID is not cached: one slow CIM query would
  // otherwise make every self-read in the next TTL return null — including the
  // Chroma writer lock's, which then persists a token-less lock (#4239).
  if (token !== null || pid !== process.pid) {
    windowsStartTokenCache.set(pid, { token, capturedAtMs: Date.now() });
  }
  return token;
}

function readStartToken(pid: number, bypassCache: boolean): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;

  if (currentPlatform() === 'linux') {
    rawProbeCount += 1;
    try {
      const raw = readFileSync(`/proc/${pid}/stat`, 'utf-8');
      const tailStart = raw.lastIndexOf(') ');
      if (tailStart < 0) return null;
      const fields = raw.slice(tailStart + 2).split(' ');
      const starttime = fields[19];
      return starttime && /^\d+$/.test(starttime) ? starttime : null;
    } catch (error: unknown) {
      logger.debug('SYSTEM', 'captureProcessStartToken: /proc read failed', {
        pid,
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  }

  if (currentPlatform() === 'win32') {
    return captureWindowsStartToken(pid, bypassCache);
  }

  rawProbeCount += 1;
  try {
    const result = spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf-8',
      timeout: 2000,
      // Uniform spawn-env discipline: sanitize even for read-only system
      // binaries so the spawn-env CI check stays a single rule (#2357/#2375).
      env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C' }
    });
    return startTokenFromSpawnResult('ps-lstart', pid, result);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'captureProcessStartToken: ps exec failed', {
      pid,
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

/**
 * True when `pid` still names the process that produced `snapshotToken`.
 *
 * Fallback semantics are deliberately asymmetric: refusing to kill must stay
 * strictly NARROWER than killing, or a token we simply could not read would
 * strand a live orphan and resurrect #2313. So only a token that was captured
 * successfully AND now differs proves reuse; an uncapturable token on either
 * side means "proceed".
 *
 * Windows caveat: captureProcessStartToken caches per-pid for 5s, so when the
 * snapshot and the revalidation fall inside one TTL this re-reads the cached
 * value and cannot detect reuse. It is therefore fully effective on POSIX
 * (/proc and ps are uncached) and best-effort on Windows — no worse than the
 * unchecked behavior it replaces.
 */
/**
 * Cached identity read. Windows caches per-pid for 5s (a CIM query is
 * ~100-300ms); POSIX always reads fresh, so the cache is Windows-only.
 *
 * Use this for OWNERSHIP checks that may run repeatedly inside one decision
 * window — verifyPidFileOwnership is the reason the cache exists. Do NOT use
 * it to authorize a kill: see isSameProcess below.
 */
export function captureProcessStartToken(pid: number): string | null {
  return readStartToken(pid, false);
}

/**
 * Lower-case executable name of `pid` without directory or `.exe` (e.g. "bun",
 * "node"), or null when it cannot be read. Uncached: used only where no start
 * token was recorded.
 */
export function captureProcessName(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'win32') {
    const native = queryWindowsProcessNameNative(pid);
    if (native !== undefined) return native;
  }
  try {
    const result = process.platform === 'win32'
      ? spawnSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).ProcessName`],
          { encoding: 'utf-8', timeout: 5000, windowsHide: true, env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C' } }
        )
      : spawnSync('ps', ['-p', String(pid), '-o', 'comm='], {
          encoding: 'utf-8',
          timeout: 2000,
          env: { ...sanitizeEnv(process.env), LC_ALL: 'C', LANG: 'C' }
        });
    if (result.status !== 0) return null;
    const name = normalizeProcessName(result.stdout.trim());
    return name.length > 0 ? name : null;
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'captureProcessName: lookup failed', {
      pid,
      error: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

/** "C:\\x\\Bun.EXE" / "/usr/bin/node" -> "bun" / "node" */
export function normalizeProcessName(nameOrPath: string): string {
  const base = nameOrPath.split(/[\\/]/).pop() ?? '';
  return base.replace(/\.exe$/i, '').toLowerCase();
}

// Linux `ps -o comm=` reports at most TASK_COMM_LEN - 1 = 15 characters.
const LINUX_COMM_MAX_CHARS = 15;

/**
 * Compare a name read by captureProcessName with one recorded from an
 * executable path. On Linux the live name is truncated to 15 characters, so a
 * longer recorded name would never match and a live owner would look reused.
 */
export function isSameProcessName(
  currentName: string,
  recordedName: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'linux') return currentName === recordedName;
  return currentName.slice(0, LINUX_COMM_MAX_CHARS) === recordedName.slice(0, LINUX_COMM_MAX_CHARS);
}

export function isSameProcess(pid: number, snapshotToken: string | null): boolean {
  if (snapshotToken === null) return true;
  // DELIBERATELY BYPASSES THE CACHE.
  //
  // Every caller of this function is authorizing an irreversible kill, and the
  // cache makes that authorization a tautology on Windows: the snapshot
  // capture populates the entry, and this revalidation reads the SAME entry
  // back, so within the 5s TTL it always matches — 100% of the time, not as a
  // race. A reused PID is then certified as the original and handed to
  // `taskkill /PID <pid> /T /F`, taking an unrelated process AND its whole
  // descendant tree with it.
  //
  // The uncached reader is intentionally NOT exported: callers can obtain a
  // bypassing verdict only through this predicate or the stricter helper
  // below, not a raw probe that could be used where caching is wanted.
  const currentToken = readStartToken(pid, true);
  if (currentToken === null) return true;
  return startTokensMatch(pid, snapshotToken, currentToken);
}

/** A fail-closed identity check for test cleanup of already snapshotted children. */
export function hasMatchingProcessStartToken(pid: number, snapshotToken: string): boolean {
  const current = readStartToken(pid, true);
  return current !== null && startTokensMatch(pid, snapshotToken, current);
}
