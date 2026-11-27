
import { Database } from 'bun:sqlite';
import type { ObservationRecord } from '../../../types/database.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../../shared/platform-source.js';
import { logger } from '../../../utils/logger.js';

export function getObservationsByFilePath(
  db: Database,
  filePath: string | string[],
  options?: { projects?: string[]; limit?: number; platformSource?: string }
): ObservationRecord[] {
  const rawLimit = options?.limit;
  const limit = Number.isInteger(rawLimit) && (rawLimit as number) > 0
    ? Math.min(rawLimit as number, 100)
    : 15;

  // #2691 — PreToolUse:Read and PostToolUse can disagree on the stored path
  // form (absolute vs project-root-relative vs cwd-relative). Accept multiple
  // candidate path forms and match observations whose files_read/files_modified
  // contain ANY of them, so context injection keyed on path is consistent
  // across the two events. De-duplicate to keep the IN() clause minimal.
  const candidatePaths = Array.from(
    new Set((Array.isArray(filePath) ? filePath : [filePath]).filter(p => typeof p === 'string' && p.length > 0))
  );
  if (candidatePaths.length === 0) {
    logger.debug('DB', 'Skipping observation file lookup with no candidate paths');
    return [];
  }

  const pathPlaceholders = candidatePaths.map(() => '?').join(',');

  let platformClause = '';
  const platformParams: string[] = [];
  if (options?.platformSource) {
    platformClause = `AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`;
    platformParams.push(normalizePlatformSource(options.platformSource));
  }

  // An array can start with '[' or one of JSON's four whitespace characters.
  // This inexpensive prefix filter skips other shapes before JSON parsing;
  // validity and array-type checks still reject padded non-arrays below.
  const arrayJson = (column: string): string =>
    `CASE WHEN ${column} GLOB '[' || char(32, 9, 10, 13) || '[]*' THEN CASE WHEN json_valid(${column}) THEN CASE WHEN json_type(${column}) = 'array' THEN ${column} ELSE '[]' END ELSE '[]' END ELSE '[]' END`;

  // Params order mirrors the two json_each subqueries (files_read, then files_modified).
  const filesMatch = (alias: string): string => `(
      EXISTS (SELECT 1 FROM json_each(${arrayJson(`${alias}.files_read`)}) WHERE value IN (${pathPlaceholders}))
      OR EXISTS (SELECT 1 FROM json_each(${arrayJson(`${alias}.files_modified`)}) WHERE value IN (${pathPlaceholders}))
    )`;
  const filesParams = [...candidatePaths, ...candidatePaths];

  let stmt;
  let params: (string | number)[];
  if (options?.projects?.length) {
    // Scoped lookup: pick matching ids from idx_observations_project_files
    // (covering: project, files_read, files_modified) and fetch full rows only
    // for the matches. The old single-statement form fetched every row of the
    // project (128 MB / 294 ms on a 38k-observation project) to test its files.
    // UNION ALL, not UNION: a deduplicating compound is merged in rowid order,
    // which steers SQLite off the covering index onto idx_observations_project_nocase.
    // IN (...) deduplicates ids anyway.
    const placeholders = options.projects.map(() => '?').join(',');
    const idsFor = (column: string): string => `
      SELECT i.id FROM observations i
      WHERE i.${column} COLLATE NOCASE IN (${placeholders}) AND ${filesMatch('i')}`;
    params = [
      ...options.projects, ...filesParams,
      ...options.projects, ...filesParams,
      ...platformParams, limit,
    ];
    stmt = db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id IN (${idsFor('project')}
        UNION ALL ${idsFor('merged_into_project')})
      ${platformClause}
      ORDER BY o.created_at_epoch DESC
      LIMIT ?
    `);
  } else {
    params = [...filesParams, ...platformParams, limit];
    stmt = db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE ${filesMatch('o')}
      ${platformClause}
      ORDER BY created_at_epoch DESC
      LIMIT ?
    `);
  }

  return stmt.all(...params) as ObservationRecord[];
}
