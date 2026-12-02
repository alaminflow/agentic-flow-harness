import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';
import { Orchestrator, reconcileDoctor } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

class ThrowingAdapter implements AgentAdapter {
  readonly name = 'mock';
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'mock', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-throw', runtimeName: 'mock', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(_req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    throw new Error('simulated adapter crash');
  }
  async cancelSession(): Promise<boolean> { return false; }
}

describe('T1: Crash-safe runs, atomic run lock, heartbeat, doctor --fix', () => {
  it('marks task and run failed when executeTask throws and allows a second runTask to succeed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t1-throw-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T1Proj', rootPath: tmpDir });
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Crash then recover',
        description: 'Test crash recovery',
        type: 'feature',
        retryBudget: 0,
      });

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      const orchestrator = new Orchestrator(db);
      const res1 = await orchestrator.runTask({
        taskId: task.id,
        adapter: new ThrowingAdapter(),
        homeDir: tmpDir,
        verificationProfile,
      });
      assert.equal(res1.status, 'failed');
      assert.ok(res1.summary.includes('simulated adapter crash'));

      const failedTask = repos.tasks.findById(task.id);
      assert.equal(failedTask?.status, 'failed');

      const crashEvents = repos.events.listByTask(task.id).filter((e) => e.event_type === 'run.crashed');
      assert.equal(crashEvents.length, 1);

      // Second runTask on the failed task should succeed
      const res2 = await orchestrator.runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        homeDir: tmpDir,
        verificationProfile,
      });
      assert.equal(res2.status, 'completed');
      assert.equal(repos.tasks.findById(task.id)?.status, 'completed');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('allows only one concurrent runTask call to claim a task via atomic CAS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t1-cas-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T1CAS', rootPath: tmpDir });
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Concurrent claim',
        description: 'Only one should win',
        type: 'feature',
      });

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      const orchestrator = new Orchestrator(db);
      const settled = await Promise.allSettled([
        orchestrator.runTask({ taskId: task.id, adapter: new MockAgentAdapter(), homeDir: tmpDir, verificationProfile }),
        orchestrator.runTask({ taskId: task.id, adapter: new MockAgentAdapter(), homeDir: tmpDir, verificationProfile }),
      ]);

      const fulfilled = settled.filter((r) => r.status === 'fulfilled');
      const rejected = settled.filter((r) => r.status === 'rejected');
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reconciles stale heartbeat runs via reconcileDoctor and allows re-run', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t1-doctor-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T1Doc', rootPath: tmpDir });
      const taskEngine = new TaskEngine(db);
      const task = taskEngine.createTask({
        projectId: proj.id,
        title: 'Stale run',
        description: 'Simulate stale heartbeat',
        type: 'feature',
      });

      assert.equal(taskEngine.claimForRun(task.id), true);
      const run = repos.runs.create(task.id, 'mock');
      repos.runs.updateStatus(run.id, 'running');
      // Backdate heartbeat_at to 5 minutes ago
      db.prepare(`UPDATE runs SET heartbeat_at = datetime('now', '-300 seconds') WHERE id = ?`).run(run.id);

      const pidDir = path.join(tmpDir, 'pids');
      fs.mkdirSync(pidDir, { recursive: true });
      const orphanRun = repos.runs.create(task.id, 'mock');
      repos.runs.updateStatus(orphanRun.id, 'completed');
      fs.writeFileSync(path.join(pidDir, `${orphanRun.id}.pid`), '999999', 'utf8');

      const actions = await reconcileDoctor(db, tmpDir);
      assert.ok(actions.some((a) => a.type === 'stale_run' && a.runId === run.id));
      assert.ok(actions.some((a) => a.type === 'stale_pid' && a.runId === orphanRun.id));
      assert.equal(repos.runs.findById(run.id)?.status, 'failed');
      assert.equal(repos.runs.findById(run.id)?.error_message, 'stale run reconciled');
      assert.equal(repos.tasks.findById(task.id)?.status, 'failed');
      assert.equal(fs.existsSync(path.join(pidDir, `${orphanRun.id}.pid`)), false);

      // Re-run should now succeed
      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        homeDir: tmpDir,
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });
      assert.equal(res.status, 'completed');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps heartbeat alive during verification and skips live PIDs in reconcileDoctor', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t1-hb-verify-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T1HB', rootPath: tmpDir });
      const taskEngine = new TaskEngine(db);

      // 1. Live PID check in reconcileDoctor (R-7)
      const liveTask = taskEngine.createTask({ projectId: proj.id, title: 'Live PID', description: 'D', type: 'feature' });
      assert.equal(taskEngine.claimForRun(liveTask.id), true);
      const liveRun = repos.runs.create(liveTask.id, 'mock');
      repos.runs.updateStatus(liveRun.id, 'running');
      db.prepare(`UPDATE runs SET heartbeat_at = datetime('now', '-300 seconds') WHERE id = ?`).run(liveRun.id);
      const pidDir = path.join(tmpDir, 'pids');
      fs.mkdirSync(pidDir, { recursive: true });
      fs.writeFileSync(path.join(pidDir, `${liveRun.id}.pid`), String(process.pid), 'utf8');

      const docActions = await reconcileDoctor(db, tmpDir);
      assert.equal(docActions.some((a) => a.runId === liveRun.id), false);
      assert.equal(repos.runs.findById(liveRun.id)?.status, 'running');

      // 2. Heartbeat keeps ticking during verification (FATAL-4)
      const verifyTask = taskEngine.createTask({ projectId: proj.id, title: 'Slow verify', description: 'D', type: 'feature' });
      let adapterDoneAt = 0;
      const res = await new Orchestrator(db).runTask({
        taskId: verifyTask.id,
        homeDir: tmpDir,
        heartbeatIntervalMs: 40,
        adapter: new MockAgentAdapter(async () => {
          adapterDoneAt = Date.now();
          // Backdate heartbeat_at right before verification starts
          const activeRun = db.prepare(`SELECT id FROM runs WHERE task_id = ?`).get(verifyTask.id) as { id: string };
          db.prepare(`UPDATE runs SET heartbeat_at = datetime('now', '-300 seconds') WHERE id = ?`).run(activeRun.id);
          return { output: 'done', exitCode: 0 };
        }),
        verificationProfile: {
          name: 'slow-check',
          checks: [{ name: 'wait', command: process.execPath, args: ['-e', 'setTimeout(() => process.exit(0), 220)'] }],
        },
      });
      assert.equal(res.status, 'completed');
      assert.ok(adapterDoneAt > 0);
      const updatedRun = repos.runs.findById(res.runId);
      assert.ok(updatedRun?.heartbeat_at);
      // Heartbeat must have been refreshed after the -300s backdate during verification
      const hbAgeMs = Date.now() - new Date(`${updatedRun.heartbeat_at.replace(' ', 'T')}Z`).getTime();
      assert.ok(hbAgeMs < 10_000, `Expected fresh heartbeat_at, got age ${hbAgeMs}ms`);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
