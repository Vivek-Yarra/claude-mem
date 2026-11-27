import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { hasObservationsByProjects, countObservationsByProjects } from '../../src/services/context/ObservationCompiler.js';

function seed(store: SessionStore, project: string, id: string, platform: string): void {
  const sessionDbId = store.createSDKSession(id, project, 'prompt', undefined, platform);
  store.ensureMemorySessionIdRegistered(sessionDbId, `mem-${id}`);
  store.storeObservation(`mem-${id}`, project, {
    type: 'discovery', title: `T-${id}`, subtitle: null, facts: [], narrative: 'n',
    concepts: [], files_read: [], files_modified: [],
  }, 1, 0, 1_700_000_000_000);
}

describe('hasObservationsByProjects', () => {
  it('is true/false by project, case-insensitively, and false for empty input', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'Alpha', 'a', 'claude');
      expect(hasObservationsByProjects(store, ['alpha'])).toBe(true);
      expect(hasObservationsByProjects(store, ['beta'])).toBe(false);
      expect(hasObservationsByProjects(store, [])).toBe(false);
    } finally { store.close(); }
  });

  it('matches through merged_into_project', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'child', 'c', 'claude');
      expect(hasObservationsByProjects(store, ['parent'])).toBe(false);
      store.db.prepare('UPDATE observations SET merged_into_project = ?').run('Parent');
      expect(hasObservationsByProjects(store, ['parent'])).toBe(true);
      expect(hasObservationsByProjects(store, ['child'])).toBe(true);
    } finally { store.close(); }
  });

  it('honours the platform filter and agrees with the count function', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'shared', 'x', 'codex');
      expect(hasObservationsByProjects(store, ['shared'], 'codex')).toBe(true);
      expect(hasObservationsByProjects(store, ['shared'], 'claude')).toBe(false);
      expect(hasObservationsByProjects(store, ['shared'])).toBe(true);
      for (const p of [undefined, 'codex', 'claude']) {
        expect(hasObservationsByProjects(store, ['shared'], p)).toBe(countObservationsByProjects(store, ['shared'], p) > 0);
      }
    } finally { store.close(); }
  });
});
