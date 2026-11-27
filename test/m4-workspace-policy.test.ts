import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { WorkspaceManager, WorkspaceError } from '../src/core/workspace-manager.js';
import { PolicyEngine } from '../src/policy/policy-engine.js';
import { createRepositories } from '../src/db/repositories.js';

const execFileAsync = promisify(execFile);

describe('Milestone 4: Worktree isolation, landing & approval gate', () => {
  it('captures tracked + untracked changes, blocks landing onto dirty repo, and lands cleanly', async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m4-repo-'));
    const tmpWt = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m4-wt-'));
    const db = openDatabase(':memory:');

    try {
      await execFileAsync('git', ['init'], { cwd: tmpRepo });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpRepo });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: tmpRepo });
      fs.writeFileSync(path.join(tmpRepo, 'index.ts'), 'export const v = 1;\n');
      await execFileAsync('git', ['add', 'index.ts'], { cwd: tmpRepo });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tmpRepo });

      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('M4Repo', tmpRepo);
      const wsMgr = new WorkspaceManager(db, tmpWt);

      const ws = await wsMgr.createWorktree(proj.id, tmpRepo, 'afh/m4-task');
      fs.writeFileSync(path.join(ws.path, 'index.ts'), 'export const v = 2;\n');
      fs.writeFileSync(path.join(ws.path, 'new-file.ts'), 'export const added = true;\n');
      fs.mkdirSync(path.join(ws.path, 'packages', 'web', 'node_modules', 'pkg'), { recursive: true });
      fs.writeFileSync(path.join(ws.path, 'packages', 'web', 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');

      const changed = await wsMgr.getChangedFiles(ws.id);
      assert.deepEqual(changed.modified, ['index.ts']);
      assert.deepEqual(changed.untracked, ['new-file.ts']);

      const diff = await wsMgr.getDiff(ws.id);
      assert.ok(diff.includes('+export const v = 2;'));
      assert.ok(diff.includes('+export const added = true;'));

      // Dirty target repo must block landing
      fs.writeFileSync(path.join(tmpRepo, 'dirty.txt'), 'uncommitted');
      await assert.rejects(() => wsMgr.landWorktree(ws.id, tmpRepo), WorkspaceError);
      fs.unlinkSync(path.join(tmpRepo, 'dirty.txt'));

      // Clean target repo lands changes and cleans up worktree
      const landRes = await wsMgr.landWorktree(ws.id, tmpRepo);
      assert.equal(landRes.applied, true);
      assert.equal(fs.existsSync(path.join(tmpRepo, 'packages', 'web', 'node_modules')), false);
      assert.equal(fs.readFileSync(path.join(tmpRepo, 'index.ts'), 'utf8'), 'export const v = 2;\n');
      assert.equal(fs.readFileSync(path.join(tmpRepo, 'new-file.ts'), 'utf8'), 'export const added = true;\n');
      assert.equal(wsMgr.getById(ws.id)?.status, 'cleaned');
    } finally {
      db.close();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpWt, { recursive: true, force: true });
    }
  });

  it('supports autoAllowCommands while keeping dangerous commands denied and lists pending approvals', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'AFH', rootPath: process.cwd() });
      const task = repos.tasks.create({ projectId: proj.id, title: 'T', description: 'D', type: 'test' });
      const run = repos.runs.create(task.id, 'opencode');

      const policy = new PolicyEngine(db, { autoAllowCommands: ['npm', 'rm'] });
      // 'rm' must NEVER be auto-allowed even if listed in config!
      assert.equal(policy.evaluate('terminal.exec', 'exec', { command: 'rm' }).decision, 'deny');
      assert.equal(policy.evaluate('terminal.exec', 'exec', { command: 'npm' }).decision, 'allow');
      assert.equal(policy.evaluate('terminal.exec', 'exec', { command: 'curl' }).decision, 'require_approval');

      const req1 = policy.requestApproval(run.id, 'Run curl');
      assert.equal(policy.listPendingApprovals().length, 1);
      policy.decideApproval(req1.id, 'approved', 'user');
      assert.equal(policy.listPendingApprovals().length, 0);
    } finally {
      db.close();
    }
  });
});
