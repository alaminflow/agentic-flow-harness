import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { isTsconfigTampered, Orchestrator } from '../src/core/orchestrator.js';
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

  it('flags modified existing test files as tamper while allowing newly added test files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t5-modtest-'));
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'test', 'existing.test.js'), 'assert(true);\n', 'utf8');
    setupRepo(repoDir);

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T5ModTest', rootPath: repoDir });
      const engine = new TaskEngine(db);
      const orchestrator = new Orchestrator(db);
      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };

      // 1. Modifying an existing test file without --review -> fails as tamper
      const tMod = engine.createTask({ projectId: proj.id, title: 'Weaken test', description: 'D', type: 'feature', retryBudget: 0 });
      const modAdapter: AgentAdapter = {
        name: 'agy',
        async detectRuntime() { return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true }; },
        async startSession(wd) { return { id: 's-mod', runtimeName: 'agy', workingDirectory: wd, startedAt: new Date().toISOString() }; },
        async executeTask(req) {
          fs.writeFileSync(path.join(req.workingDirectory, 'test', 'existing.test.js'), '// weakened\n', 'utf8');
          return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'ok', errorOutput: '', durationMs: 1, cancelled: false };
        },
        async cancelSession() { return false; },
      };
      const resMod = await orchestrator.runTask({
        taskId: tMod.id,
        adapter: modAdapter,
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt1'),
        homeDir: tmpDir,
        review: false,
        verificationProfile,
      });
      assert.equal(resMod.status, 'failed');
      assert.ok(resMod.summary.includes('verification config modified'));

      // 2. Adding a brand-new test file does NOT trigger tamper
      const tAdd = engine.createTask({ projectId: proj.id, title: 'Add test', description: 'D', type: 'feature', retryBudget: 0 });
      const addAdapter: AgentAdapter = {
        name: 'agy',
        async detectRuntime() { return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true }; },
        async startSession(wd) { return { id: 's-add', runtimeName: 'agy', workingDirectory: wd, startedAt: new Date().toISOString() }; },
        async executeTask(req) {
          fs.writeFileSync(path.join(req.workingDirectory, 'test', 'brand-new.test.js'), 'assert(1 === 1);\n', 'utf8');
          return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'ok', errorOutput: '', durationMs: 1, cancelled: false };
        },
        async cancelSession() { return false; },
      };
      const resAdd = await orchestrator.runTask({
        taskId: tAdd.id,
        adapter: addAdapter,
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt2'),
        homeDir: tmpDir,
        review: false,
        verificationProfile,
      });
      assert.equal(resAdd.status, 'completed');

      // 3. Adding a brand-new test file with --review (which runs getDiff / `git add -N`) must NOT set requires_force_land
      const tAddReview = engine.createTask({ projectId: proj.id, title: 'Add test with review', description: 'D', type: 'feature', retryBudget: 0 });
      const addReviewAdapter: AgentAdapter = {
        name: 'agy',
        async detectRuntime() { return { name: 'agy', available: true, supportsStreaming: true, supportsCancellation: true }; },
        async startSession(wd) { return { id: 's-add-rev', runtimeName: 'agy', workingDirectory: wd, startedAt: new Date().toISOString() }; },
        async executeTask(req) {
          if (req.prompt.includes('Fresh-Context Code & Integration Review')) {
            return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'REVIEW_APPROVED', errorOutput: '', durationMs: 1, cancelled: false };
          }
          fs.writeFileSync(path.join(req.workingDirectory, 'test', 'brand-new-review.test.js'), 'assert(1 === 1);\n', 'utf8');
          return { sessionId: req.sessionId, success: true, exitCode: 0, output: 'ok', errorOutput: '', durationMs: 1, cancelled: false };
        },
        async cancelSession() { return false; },
      };
      const resAddReview = await orchestrator.runTask({
        taskId: tAddReview.id,
        adapter: addReviewAdapter,
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt3'),
        homeDir: tmpDir,
        review: true,
        verificationProfile,
      });
      assert.equal(resAddReview.status, 'completed');
      assert.equal(repos.runs.findById(resAddReview.runId)?.requires_force_land, 0);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
 it('treats build-tool tsconfig rewrites as benign but flags weakened type safety (Next.js regression)', () => {
    const base = JSON.stringify({
      compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noEmit: true, jsx: 'preserve' },
      include: ['next-env.d.ts', '**/*.ts', '**/*.tsx'],
      exclude: ['node_modules'],
    });
    // Next.js reformats the file and adds allowJs on first build.
    const reformatted = JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          noUncheckedIndexedAccess: true,
          noEmit: true,
          jsx: 'preserve',
          allowJs: true,
        },
        include: ['next-env.d.ts', '**/*.ts', '**/*.tsx'],
        exclude: ['node_modules'],
      },
      null,
      2
    );
    assert.equal(isTsconfigTampered(base, reformatted), false);
    assert.equal(
      isTsconfigTampered(base, base.replace('"strict":true', '"strict":false')),
      true,
      'disabling strict must be flagged'
    );
    assert.equal(
      isTsconfigTampered(base, base.replace(',"noUncheckedIndexedAccess":true', '')),
      true,
      'removing a strict-family flag must be flagged'
    );
    assert.equal(
      isTsconfigTampered(base, base.replace('"**/*.tsx"', '"app/**/*.tsx"')),
      true,
      'narrowing the include list must be flagged'
    );
    assert.equal(isTsconfigTampered(undefined, base), true, 'new tsconfig is untrusted');
    assert.equal(isTsconfigTampered(base, '{ not json'), true, 'unparsable tsconfig fails closed');
    assert.equal(
      isTsconfigTampered(base, base.replace('"strict":true', '"strict":false')).valueOf(),
      true
    );
  });
});
