import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';
import { trustRepoConfig } from '../src/core/config.js';
import { Orchestrator, tokenizeCommand } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

describe('T8: Bootstrap robustness', () => {
  it('tokenizes quoted arguments accurately', () => {
    assert.deepEqual(tokenizeCommand('pnpm --filter "@my/app" build'), ['pnpm', '--filter', '@my/app', 'build']);
    assert.deepEqual(tokenizeCommand("node -e 'console.log(\"hi\")'"), ['node', '-e', 'console.log("hi")']);
    assert.throws(() => tokenizeCommand('pnpm --filter "unterminated'), /Unterminated quote/);
  });

  it('supports structured command form and streams progress output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t8-struct-'));
    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(wsDir);
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const orchestrator = new Orchestrator(db);
      const outputs: string[] = [];
      await orchestrator.bootstrapWorktree(
        tmpDir,
        wsDir,
        {
          commands: [
            { command: process.execPath, args: ['-e', 'require("fs").writeFileSync("boot.txt", "ok")'] },
          ],
        },
        (chunk) => outputs.push(chunk)
      );
      assert.equal(fs.readFileSync(path.join(wsDir, 'boot.txt'), 'utf8'), 'ok');
      assert.ok(outputs.some((o) => o.includes('[bootstrap] running:')));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('surfaces stderr in run error when a bootstrap command fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t8-fail-'));
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoDir);
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, '.afh'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, '.afh', 'config.json'),
      JSON.stringify({
        workspaceSetup: {
          commands: [
            { command: process.execPath, args: ['-e', 'console.error("BOOM_STDERR"); process.exit(1)'] },
          ],
        },
      }),
      'utf8'
    );
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T8Fail', rootPath: repoDir });
      trustRepoConfig(tmpDir, repoDir);
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'Boot fail', description: 'D', type: 'feature' });

      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        workspaceMode: 'worktree',
        worktreeBaseDir: path.join(tmpDir, 'wt'),
        homeDir: tmpDir,
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });

      assert.equal(res.status, 'failed');
      const runRow = repos.runs.findById(res.runId);
      assert.ok(runRow?.error_message?.includes('BOOM_STDERR'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
