/**
 * Re-render fan-out of the precomputed SessionStart context.
 *
 * The model's block (colors=false) does not depend on the host cwd, so its
 * variant key drops it and N checkouts/worktrees of one project share ONE
 * variant and cost ONE render per write. The colored terminal block
 * (colors=true) prints file headings relative to cwd (extractFirstFile in
 * TimelineRenderer), so its variants stay per cwd.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { contextCacheKeys, contextCacheVariantId } from '../../src/shared/context-cache.js';
import { emitContextInvalidation } from '../../src/shared/context-invalidation.js';
import { ContextCacheService, type ContextVariantRender } from '../../src/services/worker/ContextCacheService.js';

describe('ContextCacheService cwd fan-out', () => {
  let tempDir: string;
  let previousDataDir: string | undefined;
  let service: ContextCacheService;
  let renders: string[];
  const project = 'fanout-proj';
  const cwds = Array.from({ length: 6 }, (_, i) => `C:/ws/${project}/.claude/worktrees/wt${i}`);

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-fanout-'));
    previousDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    process.env.CLAUDE_MEM_DATA_DIR = tempDir;
    renders = [];
    service = new ContextCacheService({
      debounceMs: 10,
      renderVariant: async (keys): Promise<ContextVariantRender> => {
        renders.push(`${keys.colors}:${keys.cwd ?? ''}`);
        return { body: 'body', cacheable: true };
      },
      expandProjectReadKeys: projects => projects,
    });
    service.start();
  });

  afterEach(() => {
    service.stop();
    if (previousDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previousDataDir;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('N cwds of one project share one model-block variant and cause one render per write', async () => {
    const ids = new Set(cwds.map(cwd => contextCacheVariantId(contextCacheKeys([project], 'claude', false, cwd))));
    expect(ids.size).toBe(1);
    for (const cwd of cwds) {
      service.recordLiveRender(contextCacheKeys([project], 'claude', false, cwd), { body: 'live', cacheable: true, readKeys: [project] }, Date.now());
    }
    await service.flushPendingRenders();
    expect(service.knownVariantCount()).toBe(1);
    renders.length = 0;

    emitContextInvalidation({ projects: [project] }, 'test');
    await new Promise(resolve => setTimeout(resolve, 60));
    await service.flushPendingRenders();
    expect(renders).toEqual(['false:']);
  });

  it('colored (cwd-relative) variants stay per cwd', async () => {
    for (const cwd of cwds.slice(0, 3)) {
      service.recordLiveRender(contextCacheKeys([project], 'claude', true, cwd), { body: 'live', cacheable: true, readKeys: [project] }, Date.now());
    }
    expect(service.knownVariantCount()).toBe(3);
  });
});
