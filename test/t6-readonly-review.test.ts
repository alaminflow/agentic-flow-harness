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
import { parseArgs } from '../src/cli/args.js';
import { handleRunOrQuick } from '../src/cli/commands.js';
import { loadConfig, trustRepoConfig } from '../src/core/config.js';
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
      ['-p', 'review', '--output-format', 'json', '--mode', 'plan', '--settings', '{"permissions":{"allow":["command(*)","read_file(*)"]}}']
    );

    const parsed = parseArgs(['run', '--review', 'abc123']);
    assert.equal(parsed.flags['review'], true);
    assert.deepEqual(parsed.positionals, ['run', 'abc123']);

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
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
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

  it('wires --review flag from afh run CLI handler to Orchestrator review gate', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t6-cli-rev-'));
    const repoDir = path.join(tmpDir, 'repo');
    const binDir = path.join(tmpDir, 'bin');
    const logPath = path.join(tmpDir, 'calls.log');
    fs.mkdirSync(repoDir);
    fs.mkdirSync(binDir);

    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, '.afh'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, '.afh', 'config.json'),
      JSON.stringify({ verificationChecks: [{ name: 'pass', command: 'node', args: ['-e', 'process.exit(0)'] }] }),
      'utf8'
    );
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'a\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const agyShim = path.join(binDir, 'agy');
    fs.writeFileSync(
      agyShim,
      `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const pIdx = args.indexOf('-p');
const prompt = pIdx !== -1 ? args[pIdx + 1] : '';
fs.appendFileSync(${JSON.stringify(logPath)}, prompt.includes('Fresh-Context Code & Integration Review') ? 'review\\n' : 'exec\\n');
if (prompt.includes('Fresh-Context Code & Integration Review')) {
  console.log(JSON.stringify({ conversation_id: 'conv_rev', status: 'SUCCESS', structured_output: { approved: true, issues: [] }, response: 'REVIEW_APPROVED' }));
} else {
  fs.writeFileSync(path.join(process.cwd(), 'out.txt'), 'change\\n');
  console.log(JSON.stringify({ conversation_id: 'conv_exec', status: 'SUCCESS', response: 'done' }));
}
`,
      { mode: 0o755 }
    );

    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath ?? ''}`;
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T6CLI', rootPath: repoDir });
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'CLI Review', description: 'D', type: 'feature' });
      const cfg = loadConfig(process.env, repoDir);
      cfg.homeDir = tmpDir;
      trustRepoConfig(tmpDir, repoDir);

      const code = await handleRunOrQuick(
        {
          db,
          config: cfg,
          cwd: repoDir,
          args: parseArgs(['run', task.id, '--adapter', 'agy', '--worktree', '--review']),
          json: true,
        },
        false
      );
      assert.equal(code, 0);
      const calls = fs.readFileSync(logPath, 'utf8').trim().split('\n');
      assert.deepEqual(calls, ['exec', 'review']);
    } finally {
      process.env.PATH = prevPath;
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed when reviewer modifies the worktree and rejects --review --in-place', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t6-mut-'));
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
      const proj = repos.projects.create({ name: 'T6Mut', rootPath: repoDir });
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'Review mut', description: 'D', type: 'feature', retryBudget: 0 });
      const cfg = loadConfig(process.env, repoDir);
      cfg.homeDir = tmpDir;
      trustRepoConfig(tmpDir, repoDir);

      // 1. CLI rejects --review --in-place
      const cliCode = await handleRunOrQuick(
        {
          db,
          config: cfg,
          cwd: repoDir,
          args: parseArgs(['run', task.id, '--review', '--in-place']),
          json: true,
        },
        false
      );
      assert.equal(cliCode, 2);

      // 2. Reviewer modifying worktree fails closed
      const mutatingReviewer: AgentAdapter = {
        name: 'agy',
        async detectRuntime() { return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true }; },
        async startSession(wd) { return { id: 's-mut', runtimeName: 'agy', workingDirectory: wd, startedAt: new Date().toISOString() }; },
        async executeTask(req) {
          if (req.prompt.includes('Fresh-Context Code & Integration Review')) {
            fs.writeFileSync(path.join(req.workingDirectory, 'pwned.txt'), 'mutated\n', 'utf8');
            return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'REVIEW_APPROVED', errorOutput: '', durationMs: 1, cancelled: false };
          }
          fs.writeFileSync(path.join(req.workingDirectory, 'out.txt'), 'ok\n', 'utf8');
          return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'done', errorOutput: '', durationMs: 1, cancelled: false };
        },
        async cancelSession() { return false; },
      };

      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: mutatingReviewer,
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt'),
        homeDir: tmpDir,
        review: true,
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });
      assert.equal(res.status, 'failed');
      assert.ok(res.summary.includes('Read-only review modified the worktree'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
