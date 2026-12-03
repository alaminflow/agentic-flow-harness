import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { trustRepoConfig } from '../src/core/config.js';
import { WorkspaceManager } from '../src/core/workspace-manager.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';

const execFileAsync = promisify(execFile);

describe('Milestone 5: Orchestrator v2 (plan, worktree run, resume, report)', () => {
  it('plans, executes in isolated git worktree, verifies, writes Markdown report, and lands changes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m5-'));
    const repoDir = path.join(tmpDir, 'repo');
    const homeDir = path.join(tmpDir, 'home');
    const wtDir = path.join(tmpDir, 'wt');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });

    const db = openDatabase(':memory:');
    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
      fs.writeFileSync(path.join(repoDir, 'math.mjs'), 'export const add = (a, b) => a - b;\n');
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        JSON.stringify({
          name: 'demo',
          scripts: { test: 'node -e "import(\'./math.mjs\').then(m => { if (m.add(2,3) !== 5) process.exit(1); })"' },
        })
      );
      await execFileAsync('git', ['add', '.'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init bug'], { cwd: repoDir });

      runMigrations(db);
      const { project } = new ProjectRegistry(db).initProject(repoDir, { name: 'Demo' });
      trustRepoConfig(homeDir, repoDir);
      if (!fs.existsSync(path.join(repoDir, '.gitignore'))) {
        fs.writeFileSync(path.join(repoDir, '.gitignore'), 'node_modules/\n');
      }
      await execFileAsync('git', ['add', '.gitignore'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'chore: ignore .afh'], { cwd: repoDir });
      const taskEngine = new TaskEngine(db);
      const task = taskEngine.createTask({
        projectId: project.id,
        title: 'Fix add function',
        description: 'Change a - b to a + b in math.mjs',
        type: 'bug-fix',
        retryBudget: 1,
      });

      const orchestrator = new Orchestrator(db);
      const plan = orchestrator.planTask(task.id);
      assert.equal(taskEngine.getTask(task.id)?.status, 'planned');
      assert.equal(plan.suggestedChecks.length, 1);

      const adapter = new MockAgentAdapter(async (req) => {
        // Agent runs inside the isolated worktree, NOT repoDir!
        assert.notEqual(req.workingDirectory, repoDir);
        fs.writeFileSync(path.join(req.workingDirectory, 'math.mjs'), 'export const add = (a, b) => a + b;\n');
        return { output: 'Fixed math.mjs', exitCode: 0 };
      });

      const result = await orchestrator.runTask({
        taskId: task.id,
        adapter,
        workspaceMode: 'worktree',
        homeDir,
        worktreeBaseDir: wtDir,
      });

      assert.equal(result.status, 'completed');
      assert.ok(result.workspaceId);
      assert.ok(result.reportPath && fs.existsSync(result.reportPath));
      assert.ok(result.changedFiles?.includes('math.mjs'));

      // Main repo is still untouched before landing
      assert.ok(fs.readFileSync(path.join(repoDir, 'math.mjs'), 'utf8').includes('a - b'));

      // Session and checkpoints persisted
      const repos = createRepositories(db);
      assert.equal(repos.sessions.listByRun(result.runId).length, 1);

      // Land worktree changes onto main repo (remove .afh/ first or keep .afh/ gitignored)
      const wsMgr = new WorkspaceManager(db, wtDir);
      await wsMgr.landWorktree(result.workspaceId!, repoDir);
      assert.ok(fs.readFileSync(path.join(repoDir, 'math.mjs'), 'utf8').includes('a + b'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('resumes a failed run from checkpoint and succeeds', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m5-res-'));
    const homeDir = path.join(tmpDir, 'home');
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('AFH', tmpDir);
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Resume test',
        description: 'Fail first, resume later',
        type: 'feature',
        retryBudget: 0,
      });

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      const orchestrator = new Orchestrator(db);
      const failRes = await orchestrator.runTask({
        taskId: task.id,
        homeDir,
        verificationProfile,
        adapter: new MockAgentAdapter(async () => ({ output: '', errorOutput: 'network glitch', exitCode: 1 })),
      });
      assert.equal(failRes.status, 'failed');

      const resumeRes = await orchestrator.resumeRun(
        failRes.runId,
        new MockAgentAdapter(async (req) => {
          assert.ok(req.prompt.includes('network glitch'));
          return { output: 'recovered!', exitCode: 0 };
        }),
        { homeDir, verificationProfile }
      );
      assert.equal(resumeRes.status, 'completed');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('recreates a fresh worktree on resume when the previous worktree was pruned from disk', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m5-pruned-'));
    const repoDir = path.join(tmpDir, 'repo');
    const homeDir = path.join(tmpDir, 'home');
    const wtBase = path.join(tmpDir, 'wt');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });

    await execFileAsync('git', ['init'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'init\n');
    await execFileAsync('git', ['add', '.'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('PrunedWT', repoDir);
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Pruned worktree resume',
        description: 'Must not run in-place if worktree was deleted',
        type: 'feature',
        retryBudget: 0,
      });

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      const orchestrator = new Orchestrator(db);
      const failRes = await orchestrator.runTask({
        taskId: task.id,
        homeDir,
        workspaceMode: 'worktree',
        worktreeBaseDir: wtBase,
        verificationProfile,
        adapter: new MockAgentAdapter(async (req) => {
          fs.writeFileSync(path.join(req.workingDirectory, 'partial.txt'), 'wip\n');
          return { output: '', errorOutput: 'boom', exitCode: 1 };
        }),
      });
      assert.equal(failRes.status, 'failed');
      assert.ok(failRes.workspaceId);

      const wsMgr = new WorkspaceManager(db, wtBase);
      const oldWs = wsMgr.getById(failRes.workspaceId);
      assert.ok(oldWs);
      fs.rmSync(oldWs.path, { recursive: true, force: true });

      let resumedWorkingDir = '';
      const resumeRes = await orchestrator.resumeRun(
        failRes.runId,
        new MockAgentAdapter(async (req) => {
          resumedWorkingDir = req.workingDirectory;
          return { output: 'recovered in fresh worktree', exitCode: 0 };
        }),
        { homeDir, workspaceMode: 'worktree', worktreeBaseDir: wtBase, verificationProfile }
      );
      assert.equal(resumeRes.status, 'completed');
      assert.notEqual(resumedWorkingDir, repoDir);
      assert.ok(resumeRes.workspaceId);
      assert.notEqual(resumeRes.workspaceId, failRes.workspaceId);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
