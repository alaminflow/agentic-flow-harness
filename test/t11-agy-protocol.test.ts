import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AntigravityAdapter } from '../src/adapters/antigravity-adapter.js';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

class StructuredReviewAdapter implements AgentAdapter {
  readonly name = 'agy';
  constructor(private readonly approved: boolean) {}
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-so', runtimeName: 'agy', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    if (req.prompt.includes('Fresh-Context Code & Integration Review')) {
      assert.ok(req.jsonSchema);
      return {
        sessionId: req.sessionId,
        success: true,
        exitCode: 0,
        output: 'non-matching-text-without-token',
        errorOutput: '',
        durationMs: 1,
        cancelled: false,
        structuredOutput: {
          approved: this.approved,
          issues: this.approved ? [] : ['missing error check'],
        },
      };
    }
    fs.writeFileSync(path.join(req.workingDirectory, 'f.txt'), 'ok\n', 'utf8');
    return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'ok', errorOutput: '', durationMs: 1, cancelled: false };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

describe('T11: agy protocol upgrade, phase A', () => {
  it('appends --json-schema and --print-timeout in buildArgs', () => {
    const agy = new AntigravityAdapter();
    const args = agy.buildArgs({
      sessionId: 's1',
      prompt: 'test',
      workingDirectory: '/tmp',
      jsonSchema: { type: 'object' },
      timeoutMs: 120_000,
    });
    assert.ok(args.includes('--json-schema'));
    assert.equal(args[args.indexOf('--json-schema') + 1], '{"type":"object"}');
    assert.ok(args.includes('--print-timeout'));
    assert.equal(args[args.indexOf('--print-timeout') + 1], '2m');
  });

  it('parses SUCCESS, ERROR, CANCELED envelopes and structured_output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t11-shim-'));
    try {
      const okShim = path.join(tmpDir, 'ok.sh');
      fs.writeFileSync(
        okShim,
        `#!/bin/sh
echo '{"conversation_id":"c1","status":"SUCCESS","response":"done","structured_output":{"approved":true,"issues":[]}}'
`,
        { mode: 0o755 }
      );
      const okRes = await new AntigravityAdapter(okShim).executeTask({
        sessionId: 's1',
        prompt: 'p',
        workingDirectory: tmpDir,
      });
      assert.equal(okRes.success, true);
      assert.equal(okRes.cancelled, false);
      assert.deepEqual(okRes.structuredOutput, { approved: true, issues: [] });

      const errShim = path.join(tmpDir, 'err.sh');
      fs.writeFileSync(
        errShim,
        `#!/bin/sh
echo '{"conversation_id":"c2","status":"FAILED","error":"bad input","response":""}'
`,
        { mode: 0o755 }
      );
      const errRes = await new AntigravityAdapter(errShim).executeTask({
        sessionId: 's2',
        prompt: 'p',
        workingDirectory: tmpDir,
      });
      assert.equal(errRes.success, false);
      assert.equal(errRes.cancelled, false);
      assert.ok(errRes.errorOutput.includes('bad input'));

      const cancelShim = path.join(tmpDir, 'cancel.sh');
      fs.writeFileSync(
        cancelShim,
        `#!/bin/sh
echo '{"conversation_id":"c3","status":"CANCELED","response":""}'
`,
        { mode: 0o755 }
      );
      const cancelRes = await new AntigravityAdapter(cancelShim).executeTask({
        sessionId: 's3',
        prompt: 'p',
        workingDirectory: tmpDir,
      });
      assert.equal(cancelRes.success, false);
      assert.equal(cancelRes.cancelled, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('drives review gate approval via structuredOutput', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t11-rev-'));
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
      const proj = repos.projects.create({ name: 'T11', rootPath: repoDir });
      const engine = new TaskEngine(db);
      const orchestrator = new Orchestrator(db);

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      const tApprove = engine.createTask({ projectId: proj.id, title: 'SO approve', description: 'D', type: 'feature', retryBudget: 0 });
      const resOk = await orchestrator.runTask({
        taskId: tApprove.id,
        adapter: new StructuredReviewAdapter(true),
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt1'),
        homeDir: tmpDir,
        review: true,
        verificationProfile,
      });
      assert.equal(resOk.status, 'completed');

      const tReject = engine.createTask({ projectId: proj.id, title: 'SO reject', description: 'D', type: 'feature', retryBudget: 0 });
      const resFail = await orchestrator.runTask({
        taskId: tReject.id,
        adapter: new StructuredReviewAdapter(false),
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt2'),
        homeDir: tmpDir,
        review: true,
        verificationProfile,
      });
      assert.equal(resFail.status, 'failed');
      assert.ok(resFail.summary.includes('missing error check'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
