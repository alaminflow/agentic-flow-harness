import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { createUiServer } from '../src/ui/server.js';

class StreamingMockAdapter implements AgentAdapter {
  readonly name = 'mock';
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'mock', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-stream', runtimeName: 'mock', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    req.onOutput?.('chunk-1\n');
    req.onOutput?.('chunk-2\n');
    return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'chunk-1\nchunk-2\n', errorOutput: '', durationMs: 1, cancelled: false };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

describe('T9: Live agent output, SSE reconnect, UI stop fix', () => {
  it('persists run.output events and resumes SSE from Last-Event-ID without duplicates', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t9-sse-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T9', rootPath: tmpDir });
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'Stream', description: 'D', type: 'feature' });

      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: new StreamingMockAdapter(),
        homeDir: tmpDir,
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });
      assert.equal(res.status, 'completed');

      const outEvents = repos.events
        .listByTask(task.id)
        .filter((e) => e.run_id === res.runId && e.event_type === 'run.output');
      assert.ok(outEvents.length >= 1);
      const firstPayload = JSON.parse(outEvents[0]!.payload_json) as { chunk: string };
      assert.ok(firstPayload.chunk.includes('chunk-1'));

      // Append one more event after run so we can test Last-Event-ID skipping earlier events
      const ev1 = repos.events.append('run.output', { chunk: 'after-1' }, { taskId: task.id, runId: res.runId });
      const ev2 = repos.events.append('run.output', { chunk: 'after-2' }, { taskId: task.id, runId: res.runId });

      const server = createUiServer(db, { homeDir: tmpDir });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as { port: number };
      try {
        const sseRes = await fetch(`http://127.0.0.1:${addr.port}/api/runs/${res.runId}/stream`, {
          headers: { 'Last-Event-ID': String(ev1.id) },
        });
        const body = await sseRes.text();
        assert.ok(body.includes(`id: ${ev2.id}\n`));
        assert.ok(body.includes('after-2'));
        assert.equal(body.includes(`id: ${ev1.id}\n`), false);
      } finally {
        server.close();
      }
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('stops a run using opts.homeDir PID path via POST /api/runs/:id/stop', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t9-stop-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T9Stop', rootPath: tmpDir });
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'Stop', description: 'D', type: 'feature' });
      const run = repos.runs.create(task.id, 'mock');
      repos.runs.updateStatus(run.id, 'running');

      const pidDir = path.join(tmpDir, 'pids');
      fs.mkdirSync(pidDir, { recursive: true });
      const pidFile = path.join(pidDir, `${run.id}.pid`);
      fs.writeFileSync(pidFile, '999999', 'utf8');

      const server = createUiServer(db, { homeDir: tmpDir });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as { port: number };
      try {
        const stopRes = await fetch(`http://127.0.0.1:${addr.port}/api/runs/${run.id}/stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        assert.equal(stopRes.status, 200);
        assert.equal(fs.existsSync(pidFile), false);
        assert.equal(repos.runs.findById(run.id)?.status, 'cancelled');
      } finally {
        server.close();
      }
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('redacts secrets from agent output before persisting run.output events', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t9-redact-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T9Redact', rootPath: tmpDir });
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'Redact', description: 'D', type: 'feature' });

      const fakeSecret = 'sk-ant-secret1234567890abcdef';
      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        homeDir: tmpDir,
        adapter: new MockAgentAdapter(async (req) => {
          req.onOutput?.(`token=${fakeSecret}\n`);
          return { output: 'done', exitCode: 0 };
        }),
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });
      assert.equal(res.status, 'completed');

      const outEvents = repos.events
        .listByTask(task.id)
        .filter((e) => e.run_id === res.runId && e.event_type === 'run.output');
      assert.ok(outEvents.length >= 1);
      const combined = outEvents.map((e) => (JSON.parse(e.payload_json) as { chunk: string }).chunk).join('');
      assert.equal(combined.includes(fakeSecret), false);
      assert.ok(combined.includes('[REDACTED]'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
