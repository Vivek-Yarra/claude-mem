/**
 * Native Windows process probe (bun:ffi -> kernel32).
 *
 * Lives in its own module so that `require('bun:ffi')` is only reachable from
 * the worker bundle (same pattern as windows-listen-socket.ts). The Node-run
 * MCP server bundle imports process-identity.ts transitively and must never
 * contain a bun:* require; the worker calls installNativeWindowsProbes() at
 * startup, which registers these readers with process-identity.
 *
 * The PowerShell CIM path costs 1-5 s of synchronous event-loop time per call;
 * this one is microseconds. Output is byte-compatible with the CIM token so PID
 * files and registry records already on disk still verify. Anything unexpected
 * (Node runtime, FFI load failure, unusual Win32 error) returns `undefined` and
 * the caller falls back to the PowerShell path unchanged.
 */

import { logger } from '../utils/logger.js';
import {
  formatFileTimeAsCimToken,
  normalizeProcessName,
  registerNativeWindowsProbes,
  type LocalOffsetResolver
} from './process-identity.js';

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const ERROR_INVALID_PARAMETER = 87; // OpenProcess: no such PID
const STILL_ACTIVE = 259;

type NativeHandle = number | bigint;

interface WindowsNative {
  openProcess(pid: number): NativeHandle | null;
  lastError(): number;
  closeHandle(h: NativeHandle): void;
  creationFileTime(h: NativeHandle): bigint | null;
  localOffsetMinutes: LocalOffsetResolver;
  stillActive(h: NativeHandle): boolean | null;
  imagePath(h: NativeHandle): string | null;
}

// undefined = not tried yet; null = unavailable (Node, non-Windows, load error).
let windowsNative: WindowsNative | null | undefined;

function loadWindowsNative(): WindowsNative | null {
  if (windowsNative !== undefined) return windowsNative;
  windowsNative = null;
  // CLAUDE_MEM_DISABLE_NATIVE_PROBE=1 forces the PowerShell path (escape hatch + tests).
  if (
    process.platform !== 'win32' ||
    typeof (globalThis as { Bun?: unknown }).Bun === 'undefined' ||
    process.env.CLAUDE_MEM_DISABLE_NATIVE_PROBE === '1'
  ) {
    return null;
  }
  try {
    const { dlopen, FFIType, ptr } = require('bun:ffi') as typeof import('bun:ffi');
    const k = dlopen('kernel32.dll', {
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
      GetLastError: { args: [], returns: FFIType.u32 },
      GetProcessTimes: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32
      },
      GetExitCodeProcess: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      SystemTimeToTzSpecificLocalTime: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32
      },
      QueryFullProcessImageNameW: {
        args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32
      }
    });
    const s = k.symbols;
    windowsNative = {
      openProcess: (pid) => s.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) as unknown as NativeHandle | null,
      lastError: () => Number(s.GetLastError()),
      closeHandle: (h) => { s.CloseHandle(h as never); },
      creationFileTime: (h) => {
        const buf = new BigUint64Array(8); // creation, exit, kernel, user FILETIMEs
        const ok = s.GetProcessTimes(h as never, ptr(buf, 0), ptr(buf, 16), ptr(buf, 32), ptr(buf, 48));
        return ok ? buf[0]! : null;
      },
      localOffsetMinutes: (utcMs) => {
        // SYSTEMTIME: year, month, dayOfWeek, day, hour, minute, second, ms (u16 each).
        const u = new Date(utcMs);
        const inT = new Uint16Array([
          u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDay(), u.getUTCDate(),
          u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds(), 0
        ]);
        const out = new Uint16Array(8);
        if (!s.SystemTimeToTzSpecificLocalTime(null as never, ptr(inT), ptr(out))) {
          throw new Error('SystemTimeToTzSpecificLocalTime failed');
        }
        const localAsUtcMs = Date.UTC(out[0]!, out[1]! - 1, out[3]!, out[4]!, out[5]!, out[6]!);
        return Math.round((localAsUtcMs - Math.floor(utcMs / 1000) * 1000) / 60_000);
      },
      stillActive: (h) => {
        const code = new Uint32Array(1);
        return s.GetExitCodeProcess(h as never, ptr(code)) ? code[0] === STILL_ACTIVE : null;
      },
      imagePath: (h) => {
        const chars = new Uint16Array(32768);
        const size = new Uint32Array([chars.length]);
        const ok = s.QueryFullProcessImageNameW(h as never, 0, ptr(chars), ptr(size));
        return ok ? String.fromCharCode(...chars.subarray(0, size[0]!)) : null;
      }
    };
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'windows native probe unavailable, using powershell', {
      error: error instanceof Error ? error.message : String(error)
    });
    windowsNative = null;
  }
  return windowsNative;
}

/**
 * Runs `read` against an open query handle. Returns the value, `null` when the
 * process is gone (what the PowerShell path reports as null), or `undefined`
 * when the native path cannot answer and the caller must fall back.
 */
function withNativeProcessHandle<T>(
  pid: number,
  read: (n: WindowsNative, h: NativeHandle) => T | null
): T | null | undefined {
  const n = loadWindowsNative();
  if (!n) return undefined;
  try {
    const h = n.openProcess(pid);
    if (!h) {
      // Invalid parameter = no such PID. Access denied etc. is not "gone":
      // let PowerShell answer so behaviour is unchanged.
      return n.lastError() === ERROR_INVALID_PARAMETER ? null : undefined;
    }
    try {
      // A handle can outlive its process; CIM no longer lists exited processes.
      if (n.stillActive(h) === false) return null;
      const value = read(n, h);
      return value === null ? undefined : value;
    } finally {
      n.closeHandle(h);
    }
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'windows native probe failed, using powershell', {
      pid,
      error: error instanceof Error ? error.message : String(error)
    });
    return undefined;
  }
}

function queryWindowsCreationDateNative(pid: number): string | null | undefined {
  const n = loadWindowsNative();
  const ft = withNativeProcessHandle(pid, (nat, h) => nat.creationFileTime(h));
  if (typeof ft !== 'bigint') return ft;
  try {
    return formatFileTimeAsCimToken(ft, n!.localOffsetMinutes);
  } catch {
    return undefined; // offset lookup failed: let PowerShell answer
  }
}

function queryWindowsProcessNameNative(pid: number): string | null | undefined {
  const path = withNativeProcessHandle(pid, (n, h) => n.imagePath(h));
  if (typeof path !== 'string') return path;
  const name = normalizeProcessName(path);
  return name.length > 0 ? name : undefined;
}

/** Test seam: the native path alone; undefined when FFI cannot answer. */
export function __queryWindowsCreationDateNativeForTesting(pid: number): string | null | undefined {
  return queryWindowsCreationDateNative(pid);
}

/** Test seam: native process-name path alone. */
export function __queryWindowsProcessNameNativeForTesting(pid: number): string | null | undefined {
  return queryWindowsProcessNameNative(pid);
}

/**
 * Registers the FFI readers with process-identity. No-op unless running on
 * win32 under Bun and CLAUDE_MEM_DISABLE_NATIVE_PROBE !== '1'. Idempotent. FFI
 * is loaded lazily on first probe; a load failure degrades to PowerShell.
 */
export function installNativeWindowsProbes(): void {
  if (
    process.platform !== 'win32' ||
    typeof (globalThis as { Bun?: unknown }).Bun === 'undefined' ||
    process.env.CLAUDE_MEM_DISABLE_NATIVE_PROBE === '1'
  ) {
    return;
  }
  registerNativeWindowsProbes({
    readStartToken: queryWindowsCreationDateNative,
    readProcessName: queryWindowsProcessNameNative
  });
}
