import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { WorkspaceError, WorkspaceManager } from '../src/core/workspace-manager.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

class TamperAdapter implements AgentAdapter {
  readonly name = 'agy';
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-tamper', runtimeName: 'agy', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    if (req.prompt.includes('Fresh-Context Code & Integration Review')) {
      return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'REVIEW_APPROVED', errorOutput: '', durationMs: 1, cancelled: false };
    }
    const pkgPath = path.join(req.workingDirectory, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.scripts.test = 'exit 0';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');
    return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'tampered', errorOutput: '', durationMs: 1, cancelled: false };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

class EmptyDiffAdapter implements AgentAdapter {
  readonly name = 'agy';
  calls = 0;
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-empty', runtimeName: 'agy', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    this.calls++;
    return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'did nothing', errorOutput: '', durationMs: 1, cancelled: false };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

function setupRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
}

describe('T5: Tamper detection & unconditional empty-diff failure', () => {
  it('fails without --review when test script is tampered, sets requires_force_land with --review, and blocks land without --force', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t5-tamper-'));
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoDir);
    setupRepo(repoDir);

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T5Tamper', rootPath: repoDir });
      const engine = new TaskEngine(db);
      const orchestrator = new Orchestrator(db);

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      // Without --review: fails
      const t1 = engine.createTask({ projectId: proj.id, title: 'Tamper no review', description: 'D', type: 'feature', retryBudget: 0 });
      const res1 = await orchestrator.runTask({
        taskId: t1.id,
        adapter: new TamperAdapter(),
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt1'),
        homeDir: tmpDir,
        review: false,
        verificationProfile,
      });
      assert.equal(res1.status, 'failed');
      assert.ok(res1.summary.includes('verification config modified'));

      // With --review: succeeds and sets requires_force_land = 1
      const t2 = engine.createTask({ projectId: proj.id, title: 'Tamper with review', description: 'D', type: 'feature', retryBudget: 0 });
      const res2 = await orchestrator.runTask({
        taskId: t2.id,
        adapter: new TamperAdapter(),
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt2'),
        homeDir: tmpDir,
        review: true,
        verificationProfile,
      });
      assert.equal(res2.status, 'completed');
      assert.equal(repos.runs.findById(res2.runId)?.requires_force_land, 1);

      const wsMgr = new WorkspaceManager(db, path.join(tmpDir, 'wt2'));
      assert.ok(res2.workspaceId);
      await assert.rejects(
        () => wsMgr.landWorktree(res2.workspaceId!, repoDir, { commitMessage: 'feat: tamper' }),
        (err: unknown) => err instanceof WorkspaceError && err.message.includes('--force')
      );

      const forced = await wsMgr.landWorktree(res2.workspaceId!, repoDir, { commitMessage: 'feat: tamper', force: true });
      assert.equal(forced.applied, true);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('retries and fails an empty-diff feature task even without --review', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t5-empty-'));
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoDir);
    setupRepo(repoDir);

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T5Empty', rootPath: repoDir });
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Empty feature',
        description: 'Does nothing',
        type: 'feature',
        retryBudget: 1,
      });

      const adapter = new EmptyDiffAdapter();
      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter,
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt'),
        homeDir: tmpDir,
        review: false,
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });
      assert.equal(res.status, 'failed');
      assert.equal(adapter.calls, 2);
      assert.ok(res.summary.includes('empty diff'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
