import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

class EnvCapturingAdapter implements AgentAdapter {
  readonly requests: AgentExecutionRequest[] = [];
  constructor(readonly name: string) {}
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: this.name, available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-env', runtimeName: this.name, workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    this.requests.push(req);
    if (req.prompt.includes('Fresh-Context Code & Integration Review')) {
      return {
        sessionId: req.sessionId,
        success: true,
        exitCode: 0,
        output: 'REVIEW_APPROVED',
        errorOutput: '',
        durationMs: 1,
        cancelled: false,
      };
    }
    if (fs.existsSync(path.join(req.workingDirectory, '.git'))) {
      fs.writeFileSync(path.join(req.workingDirectory, 'work.txt'), 'done\n', 'utf8');
    }
    return {
      sessionId: req.sessionId,
      success: true,
      exitCode: 0,
      output: 'ok',
      errorOutput: '',
      durationMs: 1,
      cancelled: false,
    };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

describe('T3: Scope environment keys per adapter & sanitize review session', () => {
  it('scopes provider keys per adapter and passes sanitized env to review', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t3-env-'));
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoDir);
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'init.txt'), 'hi\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const prevEnv = {
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
      TOKENROUTER_API_KEY: process.env.TOKENROUTER_API_KEY,
      OPENCODE_CONFIG: process.env.OPENCODE_CONFIG,
      SECRET_UNRELATED: process.env.SECRET_UNRELATED,
    };
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    process.env.OPENAI_API_KEY = 'sk-openai-test';
    process.env.GEMINI_API_KEY = 'gem-test';
    process.env.GOOGLE_API_KEY = 'AIza-test';
    process.env.TOKENROUTER_API_KEY = 'sk-tokenrouter-test';
    process.env.OPENCODE_CONFIG = '/tmp/opencode.jsonc';
    process.env.SECRET_UNRELATED = 'should-never-leak';

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T3Env', rootPath: repoDir });
      const engine = new TaskEngine(db);
      const orchestrator = new Orchestrator(db);

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      // agy adapter: no provider keys
      const agyTask = engine.createTask({ projectId: proj.id, title: 'Agy env', description: 'D', type: 'feature' });
      const agyAdapter = new EnvCapturingAdapter('agy');
      await orchestrator.runTask({
        taskId: agyTask.id,
        adapter: agyAdapter,
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt1'),
        homeDir: tmpDir,
        review: true,
        verificationProfile,
      });
      assert.equal(agyAdapter.requests.length, 2); // main + review
      for (const req of agyAdapter.requests) {
        assert.ok(req.env);
        assert.equal(req.env.ANTHROPIC_API_KEY, undefined);
        assert.equal(req.env.OPENAI_API_KEY, undefined);
        assert.equal(req.env.GEMINI_API_KEY, undefined);
        assert.equal(req.env.GOOGLE_API_KEY, undefined);
        assert.equal(req.env.TOKENROUTER_API_KEY, undefined);
        assert.equal(req.env.OPENCODE_CONFIG, undefined);
        assert.equal(req.env.SECRET_UNRELATED, undefined);
      }

      // claude adapter: only ANTHROPIC_API_KEY
      const claudeTask = engine.createTask({ projectId: proj.id, title: 'Claude env', description: 'D', type: 'feature' });
      const claudeAdapter = new EnvCapturingAdapter('claude');
      await orchestrator.runTask({
        taskId: claudeTask.id,
        adapter: claudeAdapter,
        workspaceMode: 'in-place',
        homeDir: tmpDir,
        verificationProfile,
      });
      assert.equal(claudeAdapter.requests.length, 1);
      assert.equal(claudeAdapter.requests[0]?.env?.ANTHROPIC_API_KEY, 'sk-ant-test');
      assert.equal(claudeAdapter.requests[0]?.env?.OPENAI_API_KEY, undefined);
      assert.equal(claudeAdapter.requests[0]?.env?.GEMINI_API_KEY, undefined);
      assert.equal(claudeAdapter.requests[0]?.env?.TOKENROUTER_API_KEY, undefined);
      assert.equal(claudeAdapter.requests[0]?.env?.SECRET_UNRELATED, undefined);

      // opencode adapter: forwards TOKENROUTER_API_KEY and OPENCODE_* while stripping unrelated secrets
      const opencodeTask = engine.createTask({ projectId: proj.id, title: 'OpenCode env', description: 'D', type: 'feature' });
      const opencodeAdapter = new EnvCapturingAdapter('opencode');
      await orchestrator.runTask({
        taskId: opencodeTask.id,
        adapter: opencodeAdapter,
        workspaceMode: 'in-place',
        homeDir: tmpDir,
        verificationProfile,
      });
      assert.equal(opencodeAdapter.requests.length, 1);
      assert.equal(opencodeAdapter.requests[0]?.env?.TOKENROUTER_API_KEY, 'sk-tokenrouter-test');
      assert.equal(opencodeAdapter.requests[0]?.env?.OPENCODE_CONFIG, '/tmp/opencode.jsonc');
      assert.equal(opencodeAdapter.requests[0]?.env?.SECRET_UNRELATED, undefined);
    } finally {
      db.close();
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects copyFiles traversal and sibling-prefix paths', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t3-copy-'));
    const repoDir = path.join(tmpDir, 'repo');
    const siblingDir = path.join(tmpDir, 'repo-evil');
    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(repoDir);
    fs.mkdirSync(siblingDir);
    fs.mkdirSync(wsDir);
    fs.writeFileSync(path.join(siblingDir, 'secret.txt'), 'evil', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'evil'), 'evil', 'utf8');

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const orchestrator = new Orchestrator(db);

      await assert.rejects(
        () => orchestrator.bootstrapWorktree(repoDir, wsDir, { copyFiles: ['../evil'] }),
        /path traversal/
      );
      await assert.rejects(
        () => orchestrator.bootstrapWorktree(repoDir, wsDir, { copyFiles: ['../repo-evil/secret.txt'] }),
        /path traversal/
      );
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
