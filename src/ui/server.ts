import http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { MemoryStore } from '../core/memory-store.js';
import { MetricsCollector } from '../core/metrics.js';
import { Orchestrator } from '../core/orchestrator.js';
import { ProjectRegistry } from '../core/project-registry.js';
import { TaskEngine } from '../core/task-engine.js';
import { WorkspaceManager } from '../core/workspace-manager.js';
import { createRepositories } from '../db/repositories.js';
import type { TaskType } from '../db/types.js';
import { PolicyEngine } from '../policy/policy-engine.js';
import { renderDashboardHtml } from './dashboard.js';

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
      if (raw.length > 256_000) {
        reject(new Error('Request body too large.'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function isLocalHostHeader(host: string | undefined): boolean {
  if (!host) return true;
  const hostname = host.replace(/:\d+$/, '').toLowerCase();
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  } catch {
    return false;
  }
}

export function createUiServer(db: DatabaseSync, opts?: { homeDir?: string }): http.Server {
  const metrics = new MetricsCollector(db);
  const registry = new ProjectRegistry(db);
  const taskEngine = new TaskEngine(db);
  const policy = new PolicyEngine(db);
  const memory = new MemoryStore(db);
  const wsMgr = new WorkspaceManager(db);
  const repos = createRepositories(db);
  const activeSseStreams = new Set<http.ServerResponse>();

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    if (!isLocalHostHeader(req.headers.host) || !isAllowedOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'Forbidden: invalid Host or Origin.' });
      return;
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const ct = (req.headers['content-type'] ?? '').toLowerCase();
      if (!ct.startsWith('application/json')) {
        sendJson(res, 415, { error: 'Content-Type must be application/json.' });
        return;
      }
    }

    try {
      if (method === 'GET' && pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderDashboardHtml());
        return;
      }

      if (method === 'GET' && pathname === '/api/status') {
        sendJson(res, 200, metrics.collect());
        return;
      }

      if (method === 'GET' && pathname === '/api/projects') {
        sendJson(res, 200, registry.listProjects());
        return;
      }

      if (method === 'GET' && pathname === '/api/tasks') {
        const projectId = parsedUrl.searchParams.get('projectId');
        const rows = projectId
          ? taskEngine.listTasks(projectId)
          : db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100').all();
        sendJson(res, 200, rows);
        return;
      }

      if (method === 'POST' && pathname === '/api/tasks') {
        const body = await readJsonBody(req);
        if (typeof body.projectId !== 'string' || typeof body.title !== 'string' || !body.title.trim()) {
          sendJson(res, 400, { error: 'projectId and title are required.' });
          return;
        }
        const task = taskEngine.createTask({
          projectId: body.projectId,
          title: body.title.trim(),
          description: typeof body.description === 'string' ? body.description : body.title.trim(),
          type: (typeof body.type === 'string' ? body.type : 'feature') as TaskType,
        });
        sendJson(res, 201, task);
        return;
      }

      if (method === 'GET' && pathname === '/api/runs') {
        const rows = db.prepare('SELECT * FROM runs ORDER BY created_at DESC LIMIT 100').all();
        sendJson(res, 200, rows);
        return;
      }

      const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (method === 'GET' && runMatch) {
        const runId = runMatch[1]!;
        const run = repos.runs.findById(runId);
        if (!run) {
          sendJson(res, 404, { error: 'Run not found' });
          return;
        }
        const sessions = repos.sessions.listByRun(runId);
        const events = (
          db.prepare('SELECT * FROM events WHERE run_id = ? ORDER BY id DESC LIMIT 500').all(runId) as Array<Record<string, unknown>>
        ).reverse();
        const verifications = db.prepare('SELECT * FROM verifications WHERE run_id = ?').all(runId);
        const toolCalls = db.prepare('SELECT * FROM tool_calls WHERE run_id = ?').all(runId);
        const workspace = wsMgr.getByRunId(runId);
        const diff = workspace && workspace.status === 'active' ? await wsMgr.getDiff(workspace.id) : null;
        sendJson(res, 200, { run, sessions, events, verifications, toolCalls, workspace, diff });
        return;
      }

      const streamMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
      if (method === 'GET' && streamMatch) {
        const runId = streamMatch[1]!;
        const run = repos.runs.findById(runId);
        if (!run) {
          sendJson(res, 404, { error: 'Run not found' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const rawLastId = req.headers['last-event-id'];
        const parsedLastId = typeof rawLastId === 'string' ? Number(rawLastId) : 0;
        let lastEventId = Number.isFinite(parsedLastId) && parsedLastId > 0 ? parsedLastId : 0;
        let tickCount = 0;
        activeSseStreams.add(res);
        const closeStream = () => {
          clearInterval(timer);
          activeSseStreams.delete(res);
          if (!res.writableEnded) {
            res.end();
          }
        };
        const push = () => {
          try {
            if (res.writableEnded || res.destroyed) {
              closeStream();
              return;
            }
            const events = db
              .prepare('SELECT * FROM events WHERE run_id = ? AND id > ? ORDER BY id ASC')
              .all(runId, lastEventId) as Array<{ id: number }>;
            for (const ev of events) {
              lastEventId = ev.id;
              res.write(`id: ${ev.id}\ndata: ${JSON.stringify(ev)}\n\n`);
            }
            tickCount++;
            if (events.length === 0 && tickCount % 15 === 0) {
              res.write(': keepalive\n\n');
            }
            const latest = repos.runs.findById(runId);
            if (!latest || ['completed', 'failed', 'cancelled'].includes(latest.status)) {
              res.write(`event: done\ndata: ${JSON.stringify({ status: latest?.status ?? 'unknown' })}\n\n`);
              closeStream();
            }
          } catch {
            closeStream();
          }
        };
        const timer = setInterval(push, 1000);
        timer.unref?.();
        push();
        req.on('close', closeStream);
        return;
      }

      const stopMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
      if (method === 'POST' && stopMatch) {
        const runId = stopMatch[1]!;
        await new Orchestrator(db).stopRun(runId, undefined, opts?.homeDir);
        sendJson(res, 200, { stopped: true, runId });
        return;
      }

      if (method === 'GET' && pathname === '/api/approvals') {
        sendJson(res, 200, policy.listApprovals(100));
        return;
      }

      const approveMatch = pathname.match(/^\/api\/approvals\/([^/]+)\/decide$/);
      if (method === 'POST' && approveMatch) {
        const approvalId = approveMatch[1]!;
        const body = await readJsonBody(req);
        if (body.decision !== 'approved' && body.decision !== 'denied') {
          sendJson(res, 400, { error: 'decision must be "approved" or "denied".' });
          return;
        }
        const updated = policy.decideApproval(approvalId, body.decision, 'ui-user');
        sendJson(res, 200, updated);
        return;
      }

      if (method === 'GET' && pathname === '/api/memory') {
        sendJson(res, 200, memory.exportAll());
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.on('close', () => {
    for (const stream of activeSseStreams) {
      if (!stream.writableEnded) {
        stream.end();
      }
    }
    activeSseStreams.clear();
  });

  return server;
}
