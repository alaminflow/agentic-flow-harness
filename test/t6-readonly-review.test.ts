import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AntigravityAdapter } from '../src/adapters/antigravity-adapter.js';
import { ClaudeCodeAdapter } from '../src/adapters/claude-adapter.js';
import { OpenCodeAdapter } from '../src/adapters/opencode-adapter.js';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

class ReviewCapturingAdapter implements AgentAdapter {
  readonly name = 'agy';
  readonly requests: AgentExecutionRequest[] = [];
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-rev', runtimeName: 'agy', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    this.requests.push(req);
    if (req.prompt.includes('Fresh-Context Code & Integration Review')) {
      return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'REVIEW_APPROVED', errorOutput: '', durationMs: 1, cancelled: false };
    }
    fs.writeFileSync(path.join(req.workingDirectory, 'out.txt'), 'change\n', 'utf8');
    return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'done', errorOutput: '', durationMs: 1, cancelled: false };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

describe('T6: Read-only reviewer', () => {
  it('builds read-only flags for claude and agy (and documents opencode)', () => {
    const cl = new ClaudeCodeAdapter();
    assert.deepEqual(
      cl.buildArgs({ sessionId: 's1', prompt: 'review', workingDirectory: '/tmp', readOnly: true }),
      ['-p', 'review', '--output-format', 'json', '--permission-mode', 'plan']
    );

    const agy = new AntigravityAdapter();
    assert.deepEqual(
      agy.buildArgs({ sessionId: 's2', prompt: 'review', workingDirectory: '/tmp', readOnly: true, isolatedWorkspace: true }),
      ['-p', 'review', '--output-format', 'json', '--mode', 'default']
    );

    const oc = new OpenCodeAdapter();
    assert.deepEqual(
      oc.buildArgs({ sessionId: 's3', prompt: 'review', workingDirectory: '/tmp', readOnly: true }),
      ['run', '--format', 'json', '--archived', 'review']
    );
  });

  it('passes readOnly: true on Orchestrator review call', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t6-rev-'));
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoDir);
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'a\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T6', rootPath: repoDir });
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'Review test', description: 'D', type: 'feature' });

      const adapter = new ReviewCapturingAdapter();
      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter,
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt'),
        homeDir: tmpDir,
        review: true,
      });
      assert.equal(res.status, 'completed');
      assert.equal(adapter.requests.length, 2);
      assert.equal(adapter.requests[0]?.readOnly, undefined);
      assert.equal(adapter.requests[1]?.readOnly, true);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
