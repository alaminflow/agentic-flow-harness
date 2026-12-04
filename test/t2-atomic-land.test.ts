import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleUndo } from '../src/cli/commands.js';
import { parseArgs } from '../src/cli/args.js';
import { loadConfig } from '../src/core/config.js';
import { WorkspaceError, WorkspaceManager } from '../src/core/workspace-manager.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'file.txt'), 'line 1\nline 2\nline 3\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
}

function markRunVerified(db: ReturnType<typeof openDatabase>, taskId: string, runId: string): void {
  db.prepare(`UPDATE runs SET status = 'completed' WHERE id = ?`).run(runId);
  db.prepare(
    `INSERT INTO verifications (id, task_id, run_id, profile_name, status, summary, evidence_json)
     VALUES (?, ?, ?, 'test', 'passed', 'ok', '[]')`
  ).run(`ver-${runId}`, taskId, runId);
}

describe('T2: Atomic landing (cherry-pick), persist land SHA, afh undo', () => {
  it('aborts cleanly on conflict leaving main repo byte-identical', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t2-conflict-'));
    const repoDir = path.join(tmpDir, 'repo');
    const wtBase = path.join(tmpDir, 'wt');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir);

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T2Conflict', rootPath: repoDir });
      const task = repos.tasks.create({ projectId: proj.id, title: 'T2', description: 'D', type: 'feature' });
      const run = repos.runs.create(task.id, 'mock');
      markRunVerified(db, task.id, run.id);

      const wsMgr = new WorkspaceManager(db, wtBase);
      const ws = await wsMgr.createWorktree(proj.id, repoDir, 'afh/conflict-test', run.id);

      // Edit same line in worktree
      fs.writeFileSync(path.join(ws.path, 'file.txt'), 'worktree line 1\nline 2\nline 3\n', 'utf8');

      // Commit a conflicting change in main
      fs.writeFileSync(path.join(repoDir, 'file.txt'), 'main line 1\nline 2\nline 3\n', 'utf8');
      execFileSync('git', ['add', 'file.txt'], { cwd: repoDir });
      execFileSync('git', ['commit', '-m', 'main conflicting edit'], { cwd: repoDir });
      const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      const contentBefore = fs.readFileSync(path.join(repoDir, 'file.txt'), 'utf8');

      await assert.rejects(
        () => wsMgr.landWorktree(ws.id, repoDir, { commitMessage: 'feat: conflict' }),
        (err: unknown) => err instanceof WorkspaceError && err.message.includes('file.txt')
      );

      const headAfter = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      const statusAfter = execFileSync('git', ['status', '--porcelain'], { cwd: repoDir, encoding: 'utf8' }).trim();
      const contentAfter = fs.readFileSync(path.join(repoDir, 'file.txt'), 'utf8');

      assert.equal(headAfter, headBefore);
      assert.equal(statusAfter, '');
      assert.equal(contentAfter, contentBefore);

      // E1: Failed land must roll back its temporary worktree commit so diff & retry remain intact
      const remainingDiff = await wsMgr.getDiff(ws.id);
      assert.ok(remainingDiff.includes('worktree line 1'));
      assert.equal(wsMgr.getById(ws.id)?.status, 'active');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists land_commit_sha on commit land and reverts via afh undo', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t2-undo-'));
    const repoDir = path.join(tmpDir, 'repo');
    const wtBase = path.join(tmpDir, 'wt');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir);

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T2Undo', rootPath: repoDir });
      const task = repos.tasks.create({ projectId: proj.id, title: 'Add feature', description: 'D', type: 'feature' });
      const run = repos.runs.create(task.id, 'mock');
      markRunVerified(db, task.id, run.id);

      const wsMgr = new WorkspaceManager(db, wtBase);
      const ws = await wsMgr.createWorktree(proj.id, repoDir, 'afh/undo-test', run.id);
      fs.writeFileSync(path.join(ws.path, 'file.txt'), 'updated content\n', 'utf8');

      const landRes = await wsMgr.landWorktree(ws.id, repoDir, { commitMessage: 'feat: update file' });
      assert.equal(landRes.applied, true);
      assert.ok(landRes.commitSha);

      const updatedWs = wsMgr.getById(ws.id);
      assert.equal(updatedWs?.land_commit_sha, landRes.commitSha);
      assert.equal(fs.readFileSync(path.join(repoDir, 'file.txt'), 'utf8'), 'updated content\n');

      const cfg = loadConfig(process.env, repoDir);
      const exitCode = await handleUndo({
        db,
        config: cfg,
        cwd: repoDir,
        args: parseArgs(['undo', run.id.slice(0, 8)]),
        json: true,
      });
      assert.equal(exitCode, 0);
      assert.equal(fs.readFileSync(path.join(repoDir, 'file.txt'), 'utf8'), 'line 1\nline 2\nline 3\n');
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('leaves staged changes and no commit when landed without commitMessage', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t2-nocommit-'));
    const repoDir = path.join(tmpDir, 'repo');
    const wtBase = path.join(tmpDir, 'wt');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir);

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T2NoCommit', rootPath: repoDir });
      const task = repos.tasks.create({ projectId: proj.id, title: 'Staged only', description: 'D', type: 'feature' });
      const run = repos.runs.create(task.id, 'mock');
      markRunVerified(db, task.id, run.id);

      const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      const wsMgr = new WorkspaceManager(db, wtBase);
      const ws = await wsMgr.createWorktree(proj.id, repoDir, 'afh/nocommit-test', run.id);
      fs.writeFileSync(path.join(ws.path, 'newfile.txt'), 'staged content\n', 'utf8');

      const landRes = await wsMgr.landWorktree(ws.id, repoDir, {});
      assert.equal(landRes.applied, true);
      assert.equal(landRes.commitSha, undefined);

      const headAfter = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
      assert.equal(headAfter, headBefore);

      const staged = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: repoDir, encoding: 'utf8' }).trim();
      assert.equal(staged, 'newfile.txt');
      assert.equal(wsMgr.getById(ws.id)?.land_commit_sha, null);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses to land failed or unverified runs unless allowUnverified is passed, and keeps split flags independent', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t2-gate-'));
    const repoDir = path.join(tmpDir, 'repo');
    const wtBase = path.join(tmpDir, 'wt');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir);

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T2Gate', rootPath: repoDir });
      const task = repos.tasks.create({ projectId: proj.id, title: 'Failed run', description: 'D', type: 'feature' });
      const run = repos.runs.create(task.id, 'mock');
      repos.runs.updateStatus(run.id, 'failed', 'verification failed');

      const wsMgr = new WorkspaceManager(db, wtBase);
      const ws = await wsMgr.createWorktree(proj.id, repoDir, 'afh/failed-gate', run.id);
      fs.writeFileSync(path.join(ws.path, 'bad.txt'), 'token=sk-ant-secret1234567890abcdef\n', 'utf8');

      // 1. Refuses failed run by default
      await assert.rejects(
        () => wsMgr.landWorktree(ws.id, repoDir, { commitMessage: 'should fail' }),
        (err: unknown) => err instanceof WorkspaceError && err.message.includes('--allow-unverified')
      );

      // 2. allowUnverified alone still runs secret scan (split gates are independent)
      await assert.rejects(
        () => wsMgr.landWorktree(ws.id, repoDir, { allowUnverified: true, commitMessage: 'should still fail' }),
        (err: unknown) => err instanceof WorkspaceError && err.message.includes('--allow-secrets')
      );

      // 3. Both allowUnverified + allowSecrets succeeds
      const res = await wsMgr.landWorktree(ws.id, repoDir, {
        allowUnverified: true,
        allowSecrets: true,
        commitMessage: 'override both',
      });
      assert.equal(res.applied, true);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects unstaged tracked short-name files in hasUncommittedChanges while ignoring .afh/', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t2-uncommitted-'));
    const repoDir = path.join(tmpDir, 'repo');
    const wtBase = path.join(tmpDir, 'wt');
    fs.mkdirSync(repoDir);
    initGitRepo(repoDir);

    // Commit a 1-char tracked file so an unstaged modification produces " M a"
    fs.writeFileSync(path.join(repoDir, 'a'), 'v1\n', 'utf8');
    execFileSync('git', ['add', 'a'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'add short file'], { cwd: repoDir });

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const wsMgr = new WorkspaceManager(db, wtBase);

      // Untracked .afh/ alone must not count as uncommitted changes
      fs.mkdirSync(path.join(repoDir, '.afh'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, '.afh', 'state.json'), '{}', 'utf8');
      assert.equal(await wsMgr.hasUncommittedChanges(repoDir), false);

      // Unstaged tracked modification (" M a") must be detected (not mis-sliced by trim().slice(3))
      fs.writeFileSync(path.join(repoDir, 'a'), 'v2\n', 'utf8');
      assert.equal(await wsMgr.hasUncommittedChanges(repoDir), true);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
