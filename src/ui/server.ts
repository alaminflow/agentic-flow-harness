import http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { MetricsCollector } from '../core/metrics.js';
import { ProjectRegistry } from '../core/project-registry.js';

export function createUiServer(db: DatabaseSync): http.Server {
  const metrics = new MetricsCollector(db);
  const registry = new ProjectRegistry(db);

  return http.createServer((req, res) => {
    const url = req.url ?? '/';

    if (url === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(metrics.collect()));
      return;
    }

    if (url === '/api/projects') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(registry.listProjects()));
      return;
    }

    if (url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><head><title>AFH Dashboard</title></head><body><h1>AlaminFlow Engineering Harness</h1><p>Endpoints: <a href="/api/status">/api/status</a> | <a href="/api/projects">/api/projects</a></p></body></html>`
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
}
