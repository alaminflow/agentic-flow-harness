import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { parseArgs } from '../src/cli/args.js';
import { handleAuto } from '../src/cli/commands.js';
import { loadConfig, trustRepoConfig } from '../src/core/config.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

class TimedDagAdapter implements AgentAdapter {
  readonly name = 'mock';
  readonly events: Array<{ title: string; event: 'start' | 'end'; at: number }> = [];
  private readonly t0 = Date.now();

  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'mock', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-dag', runtimeName: 'mock', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    const match = req.prompt.match(/Task:\s*(.+)/);
    const title = match?.[1]?.trim() ?? 'unknown';
    this.events.push({ title, event: 'start', at: Date.now() - this.t0 });
    const delay = title === 'SlowIndependent' ? 250 : 25;
    await new Promise((r) => setTimeout(r, delay));
    this.events.push({ title, event: 'end', at: Date.now() - this.t0 });
    return {
      sessionId: req.sessionId,
      success: true,
      exitCode: 0,
      output: title,
      errorOutput: '',
      durationMs: delay,
      cancelled: false,
    };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

describe('T12: Continuous DAG scheduler', () => {
  it('starts dependent task immediately after its dependency finishes without waiting for unrelated slow task', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t12-dag-'));
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoDir);
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, '.afh'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, '.afh', 'config.json'),
      JSON.stringify({ verificationChecks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }] }),
      'utf8'
    );
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'a\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T12', rootPath: repoDir });
      const engine = new TaskEngine(db);

      const fastA = engine.createTask({ projectId: proj.id, title: 'FastA', description: 'D', type: 'feature', priority: 10 });
      engine.createTask({ projectId: proj.id, title: 'SlowIndependent', description: 'D', type: 'feature', priority: 5 });
      const fastDep = engine.createTask({ projectId: proj.id, title: 'FastDepOnA', description: 'D', type: 'feature', priority: 10 });
      engine.addDependency(fastDep.id, fastA.id);

      const adapter = new TimedDagAdapter();
      const cfg = loadConfig(process.env, repoDir);
      cfg.homeDir = tmpDir;
      trustRepoConfig(tmpDir, repoDir);
      const code = await handleAuto(
        {
          db,
          config: cfg,
          cwd: repoDir,
          args: parseArgs(['auto', '--parallel', '2', '--json']),
          json: true,
        },
        adapter
      );
      assert.equal(code, 0);

      const slowEnd = adapter.events.find((e) => e.title === 'SlowIndependent' && e.event === 'end')!.at;
      const depStart = adapter.events.find((e) => e.title === 'FastDepOnA' && e.event === 'start')!.at;
      const fastAEnd = adapter.events.find((e) => e.title === 'FastA' && e.event === 'end')!.at;

      assert.ok(depStart >= fastAEnd, `FastDepOnA (${depStart}ms) must start after FastA (${fastAEnd}ms)`);
      assert.ok(depStart < slowEnd, `FastDepOnA (${depStart}ms) should start before SlowIndependent finishes (${slowEnd}ms)`);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
