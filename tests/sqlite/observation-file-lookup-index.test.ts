import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../src/services/sqlite/observations/get.js';
import { DEFAULT_PLATFORM_SOURCE } from '../../src/shared/platform-source.js';

// The pre-index implementation, verbatim, as the reference.
function legacy(db: SessionStore['db'], paths: string[], projects: string[], platform?: string, limit = 15) {
  const ph = paths.map(() => '?').join(',');
  const pp = projects.map(() => '?').join(',');
  const aj = (c: string) =>
    `CASE WHEN ${c} GLOB '[' || char(32, 9, 10, 13) || '[]*' THEN CASE WHEN json_valid(${c}) THEN CASE WHEN json_type(${c}) = 'array' THEN ${c} ELSE '[]' END ELSE '[]' END ELSE '[]' END`;
  const params: (string | number)[] = [...paths, ...paths, ...projects, ...projects];
  let plat = '';
  if (platform) { plat = `AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`; params.push(platform); }
  params.push(limit);
  return db.prepare(`
    SELECT o.* FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
    WHERE (EXISTS (SELECT 1 FROM json_each(${aj('o.files_read')}) WHERE value IN (${ph}))
        OR EXISTS (SELECT 1 FROM json_each(${aj('o.files_modified')}) WHERE value IN (${ph})))
      AND (o.project COLLATE NOCASE IN (${pp}) OR o.merged_into_project COLLATE NOCASE IN (${pp}))
    ${plat} ORDER BY created_at_epoch DESC LIMIT ?`).all(...params) as Array<{ id: number }>;
}

function add(store: SessionStore, project: string, tag: string, platform: string, epoch: number, read: string[], mod: string[]) {
  const sid = store.createSDKSession(`c-${tag}`, project, 'p', undefined, platform);
  store.ensureMemorySessionIdRegistered(sid, `m-${tag}`);
  return store.storeObservation(`m-${tag}`, project, {
    type: 'discovery', title: `T-${tag}`, subtitle: null, facts: [], narrative: tag,
    concepts: [], files_read: read, files_modified: mod,
  }, 1, 0, epoch);
}

describe('observation file lookup index', () => {
  it('creates the covering index and the scoped plan uses it', () => {
    const store = new SessionStore(':memory:');
    try {
      const idx = store.db.query("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_observations_project_files'").get();
      expect(idx).not.toBeNull();
      // idempotent
      store.db.run('CREATE INDEX IF NOT EXISTS idx_observations_project_files ON observations(project COLLATE NOCASE, created_at_epoch DESC, files_read, files_modified)');
      // Capture the SQL getObservationsByFilePath really prepares and EXPLAIN it.
      const prepared: string[] = [];
      const spy = { prepare: (sql: string) => { prepared.push(sql); return store.db.prepare(sql); } } as unknown as typeof store.db;
      getObservationsByFilePath(spy, '/a.ts', { projects: ['x'] });
      const sql = prepared.find(q => q.includes('idx_observations_project_files') || q.includes('UNION ALL'))!;
      const plan = store.db.query(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...Array((sql.match(/\?/g) ?? []).length).fill('x')) as Array<{ detail: string }>;
      expect(plan.map(p => p.detail).join(' | ')).toContain('COVERING INDEX idx_observations_project_files');
    } finally { store.close(); }
  });

  it('returns the same rows as the legacy query', () => {
    const store = new SessionStore(':memory:');
    try {
      add(store, 'Proj', 'read', 'claude', 1_000, ['/a.ts'], []);
      add(store, 'proj', 'mod', 'claude', 2_000, [], ['/a.ts']);
      add(store, 'other', 'merged', 'claude', 3_000, ['/a.ts'], []);
      add(store, 'other', 'unmerged', 'claude', 3_500, ['/a.ts'], []);
      add(store, 'Proj', 'codex', 'codex', 4_000, ['/a.ts'], []);
      add(store, 'Proj', 'nomatch', 'claude', 5_000, ['/zzz.ts'], ['/yyy.ts']);
      add(store, 'elsewhere', 'foreign', 'claude', 6_000, ['/a.ts'], []);
      store.db.prepare("UPDATE observations SET merged_into_project = 'Proj' WHERE title = 'T-merged'").run();
      store.db.prepare("UPDATE observations SET files_read = 'not json' WHERE title = 'T-nomatch'").run();

      for (const platform of [undefined, 'claude', 'codex']) {
        for (const paths of [['/a.ts'], ['/a.ts', '/zzz.ts'], ['/none']]) {
          for (const limit of [15, 2]) {
            const want = legacy(store.db, paths, ['proj'], platform, limit).map(r => r.id);
            const got = getObservationsByFilePath(store.db, paths, { projects: ['proj'], platformSource: platform, limit }).map(r => r.id);
            expect(got).toEqual(want);
          }
        }
      }
      const all = getObservationsByFilePath(store.db, '/a.ts', { projects: ['proj'] }).map(r => (r as any).title);
      expect(all).toEqual(['T-codex', 'T-merged', 'T-mod', 'T-read']);
      const codex = getObservationsByFilePath(store.db, '/a.ts', { projects: ['proj'], platformSource: 'codex' }).map(r => (r as any).title);
      expect(codex).toEqual(['T-codex']);
    } finally { store.close(); }
  });
});
