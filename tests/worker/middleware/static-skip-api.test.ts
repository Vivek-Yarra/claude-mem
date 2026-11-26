import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { createMiddleware } from '../../../src/services/worker/http/middleware.js';
import { ViewerRoutes } from '../../../src/services/worker/http/routes/ViewerRoutes.js';
import { getPackageRoot } from '../../../src/shared/paths.js';

// /api/* and /health never map to a UI file, so the static middleware must not
// stat the filesystem for them (health checks would queue behind the fs pool).
describe('createMiddleware static file serving', () => {
  let server: http.Server;
  let port: number;
  let statSpy: ReturnType<typeof spyOn>;
  let statPaths: string[];
  let uiDir: string;

  beforeEach(async () => {
    uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-skip-api-'));
    fs.writeFileSync(path.join(uiDir, 'some-ui-asset.js'), 'console.log("ui");');
    const app = express();
    for (const mw of createMiddleware(uiDir)) app.use(mw);
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));
    app.get('/api/some-ui-asset.js', (_req, res) => res.json({ route: 'api' }));

    statPaths = [];
    const realStat = fs.stat;
    statSpy = spyOn(fs, 'stat').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      statPaths.push(String(p));
      return (realStat as (...a: unknown[]) => unknown)(p, ...rest);
    }) as unknown as typeof fs.stat);

    await new Promise<void>(resolve => {
      server = app.listen(0, '127.0.0.1', () => {
        port = (server.address() as { port: number }).port;
        resolve();
      });
    });
  });

  afterEach(async () => {
    statSpy.mockRestore();
    fs.rmSync(uiDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  function get(path: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path }, res => {
        let body = '';
        res.on('data', chunk => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }).on('error', reject);
    });
  }

  it('does not touch the filesystem for /api/health or /health', async () => {
    expect((await get('/api/health')).status).toBe(200);
    expect((await get('/health')).status).toBe(200);
    expect(statPaths.filter(p => p.startsWith(uiDir))).toEqual([]);
  });

  it('routes /api/* paths that look like UI assets to the API handler, not the static file', async () => {
    const res = await get('/api/some-ui-asset.js');
    expect(JSON.parse(res.body)).toEqual({ route: 'api' });
  });

  it('still serves UI assets from plugin/ui', async () => {
    const res = await get('/some-ui-asset.js');
    expect(res.status).toBe(200);
    expect(res.body).toBe('console.log("ui");');
    expect(statPaths.some(p => p.startsWith(uiDir))).toBe(true);
  });
});

// ViewerRoutes mounts its own static handler; it must skip /api and /health too.
describe('ViewerRoutes static file serving', () => {
  it('does not stat the UI directory for /api/* or /health', async () => {
    const uiRoot = path.join(getPackageRoot(), 'ui');
    const app = express();
    new ViewerRoutes(null as never, null as never, null as never).setupRoutes(app);
    app.get('/api/probe', (_req, res) => res.json({ ok: true }));

    const statPaths: string[] = [];
    const realStat = fs.stat;
    const statSpy = spyOn(fs, 'stat').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      statPaths.push(String(p));
      return (realStat as (...a: unknown[]) => unknown)(p, ...rest);
    }) as unknown as typeof fs.stat);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as { port: number }).port;
    const get = (p: string) => new Promise<number>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: p }, res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); }).on('error', reject);
    });
    try {
      expect(await get('/api/probe')).toBe(200);
      // The real /health handler needs a live DatabaseManager; only the stat matters here.
      await get('/health');
      expect(statPaths.filter(p => p.startsWith(uiRoot))).toEqual([]);
    } finally {
      statSpy.mockRestore();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
