import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { projectReadKeys } from '../../src/services/sqlite/project-read-keys.js';

function addObs(store: SessionStore, project: string, tag: string): void {
  const sid = store.createSDKSession(`c-${tag}`, project, 'p', undefined, 'claude');
  store.ensureMemorySessionIdRegistered(sid, `m-${tag}`);
  store.storeObservation(`m-${tag}`, project, {
    type: 'discovery', title: `T-${tag}`, subtitle: null, facts: [], narrative: tag,
    concepts: [], files_read: [], files_modified: [],
  }, 1, 0, 1_700_000_000_000);
}

// The observation-spelling lookup before the skip-scan, verbatim.
function oldSpellings(store: SessionStore, projects: string[]): string[] {
  const ph = projects.map(() => '?').join(',');
  return (store.db.prepare(`SELECT project FROM observations WHERE project COLLATE NOCASE IN (${ph})`).all(...projects) as Array<{ project: string }>)
    .map(r => r.project);
}
function skipScanSpellings(store: SessionStore, projects: string[]): string[] {
  const ph = projects.map(() => '?').join(',');
  return (store.db.prepare(`WITH RECURSIVE d(p) AS (SELECT MIN(project) FROM observations
    UNION ALL SELECT (SELECT MIN(project) FROM observations WHERE project > d.p) FROM d WHERE p IS NOT NULL)
    SELECT p FROM d WHERE p COLLATE NOCASE IN (${ph})`).all(...projects) as Array<{ p: string }>).map(r => r.p);
}

describe('projectReadKeys observation skip-scan', () => {
  it('finds the same spelling set as the row-enumerating query, and walks the binary index', () => {
    const store = new SessionStore(':memory:');
    try {
      let n = 0;
      for (const project of ['Repo', 'repo', 'REPO', 'repo', 'other', 'Other', 'zzz', 'repo-x']) addObs(store, project, `${n++}`);
      for (const query of [['repo'], ['OTHER'], ['repo', 'zzz'], ['missing'], ['repo-x', 'Repo']]) {
        expect(new Set(skipScanSpellings(store, query))).toEqual(new Set(oldSpellings(store, query)));
        const keys = new Set(projectReadKeys(store.db, query));
        for (const spelling of oldSpellings(store, query)) expect(keys.has(spelling)).toBe(true);
      }
      expect(new Set(projectReadKeys(store.db, ['repo']))).toEqual(new Set(['repo', 'Repo', 'REPO']));
      const plan = (store.db.query(`EXPLAIN QUERY PLAN WITH RECURSIVE d(p) AS (SELECT MIN(project) FROM observations
        UNION ALL SELECT (SELECT MIN(project) FROM observations WHERE project > d.p) FROM d WHERE p IS NOT NULL)
        SELECT p FROM d`).all() as Array<{ detail: string }>).map(r => r.detail).join(' | ');
      expect(plan).toContain('idx_observations_project');
      expect(plan).not.toContain('SCAN observations');
    } finally { store.close(); }
  });
});
