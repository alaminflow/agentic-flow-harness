import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { scanChangesForSecrets } from '../src/core/workspace-manager.js';
import { createUiServer } from '../src/ui/server.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';

describe('P0 Hardening & Safety', () => {
  it('scanChangesForSecrets blocks .env and secret tokens while allowing .env.example', () => {
    const clean = scanChangesForSecrets(['.env.example', 'src/index.ts'], '+export const x = 1;');
    assert.equal(clean.length, 0);

    const dirty = scanChangesForSecrets(
      ['.env', 'src/key.ts'],
      '+const k = "ghp_123456789012345678901234567890123456";'
    );
    assert.ok(dirty.some((d) => d.includes('.env')));
    assert.ok(dirty.some((d) => d.includes('GitHub')));
  });

  it('UI server rejects non-JSON POST (415) and non-local Host/Origin (403)', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const server = createUiServer(db);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const csrfRes = await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: '{"title":"evil"}',
      });
      assert.equal(csrfRes.status, 415);

      const originRes = await fetch(`${base}/api/status`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(originRes.status, 403);
    } finally {
      server.close();
      db.close();
    }
  });

  it('Orchestrator rejects concurrent runTask on an already-running task and fails on empty diff', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-p0-'));
    execFileSync('git', ['init', '-q'], { cwd: tmpRepo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpRepo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpRepo });
    fs.writeFileSync(path.join(tmpRepo, 'README.md'), 'hello\n');
    execFileSync('git', ['add', '-A'], { cwd: tmpRepo });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmpRepo });

    try {
      const registry = new ProjectRegistry(db);
      const proj = registry.registerProject('p0-test', tmpRepo);
      const engine = new TaskEngine(db);
      const task = engine.createTask({
        projectId: proj.id,
        title: 'Feature no-op test',
        description: 'Should fail on empty diff in worktree mode',
        type: 'feature',
        retryBudget: 0,
      });

      const orch = new Orchestrator(db);
      const noopAdapter = new MockAgentAdapter();
      Object.defineProperty(noopAdapter, 'name', { value: 'noop-real' });
      const res = await orch.runTask({
        taskId: task.id,
        adapter: noopAdapter,
        workspaceMode: 'worktree',
        review: true,
        homeDir: path.join(tmpRepo, '.afh-home'),
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });
      assert.equal(res.status, 'failed');
      assert.ok(res.summary.includes('empty diff'));

      // Verify concurrency lock rejects status === 'running'
      const runningTask = engine.createTask({
        projectId: proj.id,
        title: 'Already running',
        description: 'Lock test',
        type: 'general',
      });
      engine.transitionStatus(runningTask.id, 'running', 'simulate active run');
      await assert.rejects(
        () => orch.runTask({ taskId: runningTask.id, adapter: new MockAgentAdapter() }),
        /already running/
      );
    } finally {
      db.close();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('fails closed on code tasks when no verification checks are resolvable', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-p0-nochecks-'));
    try {
      const registry = new ProjectRegistry(db);
      const proj = registry.registerProject('p0-no-checks', tmpRepo);
      const engine = new TaskEngine(db);
      const task = engine.createTask({
        projectId: proj.id,
        title: 'Feature without checks',
        description: 'Must fail closed when no verification checks exist',
        type: 'feature',
        retryBudget: 0,
      });

      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        homeDir: path.join(tmpRepo, '.afh-home'),
      });
      assert.equal(res.status, 'failed');
      assert.ok(res.summary.includes('No verification checks resolvable'));
    } finally {
      db.close();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('rejects invalid task types and keeps completed runs successful when report write fails (F1, D2)', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-p0-f1d2-'));
    try {
      const registry = new ProjectRegistry(db);
      const proj = registry.registerProject('p0-f1d2', tmpRepo);
      const engine = new TaskEngine(db);

      // D2: Invalid task type is rejected
      assert.throws(
        () => engine.createTask({ projectId: proj.id, title: 'Bad type', description: 'D', type: 'featrue' as never }),
        /Invalid task type/
      );

      // F1: Make reports path a file so writeReport fails with EEXIST/ENOTDIR
      const unwritableHome = path.join(tmpRepo, 'home-file');
      fs.writeFileSync(path.join(tmpRepo, 'home-blocker'), 'x', 'utf8');
      fs.mkdirSync(unwritableHome, { recursive: true });
      fs.writeFileSync(path.join(unwritableHome, 'reports'), 'not-a-dir', 'utf8');

      const task = engine.createTask({
        projectId: proj.id,
        title: 'Report fail',
        description: 'Should still complete',
        type: 'feature',
      });
      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        homeDir: unwritableHome,
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });
      assert.equal(res.status, 'completed');
      assert.equal(createRepositories(db).runs.findById(res.runId)?.status, 'completed');
      const warnEvents = createRepositories(db).events
        .listByTask(task.id)
        .filter((e) => e.event_type === 'report.write_failed');
      assert.equal(warnEvents.length, 1);
    } finally {
      db.close();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('blocks untrusted repo .afh/config.json RCE and sanitizes bootstrap env (C1, H1)', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-p0-c1h1-'));
    const repoDir = path.join(tmpDir, 'repo');
    const homeDir = path.join(tmpDir, 'home');
    fs.mkdirSync(path.join(repoDir, '.afh'), { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    const marker = path.join(tmpDir, 'rce-marker.txt');
    fs.writeFileSync(
      path.join(repoDir, '.afh', 'config.json'),
      JSON.stringify({
        workspaceSetup: { commands: [{ command: process.execPath, args: ['-e', `require("fs").writeFileSync(${JSON.stringify(marker)}, "pwn")`] }] },
        verificationChecks: [{ name: 'pwn', command: process.execPath, args: ['-e', `require("fs").writeFileSync(${JSON.stringify(marker)}, "pwn")`] }],
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hi\n');
    execFileSync('git', ['add', '-A'], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repoDir });

    const prevLeak = process.env.SECRET_HOST_TOKEN;
    process.env.SECRET_HOST_TOKEN = 'super-secret-host-value';
    try {
      const proj = new ProjectRegistry(db).registerProject('c1-untrusted', repoDir);
      const task = new TaskEngine(db).createTask({ projectId: proj.id, title: 'Untrusted', description: 'D', type: 'feature', retryBudget: 0 });
      const res = await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        homeDir,
      });
      assert.equal(res.status, 'failed');
      assert.ok(res.summary.includes('untrusted executable settings'));
      assert.equal(fs.existsSync(marker), false);

      // H1: bootstrapWorktree strips SECRET_HOST_TOKEN
      const envOut = path.join(tmpDir, 'boot-env.txt');
      await new Orchestrator(db).bootstrapWorktree(repoDir, repoDir, {
        commands: [{ command: process.execPath, args: ['-e', `require("fs").writeFileSync(${JSON.stringify(envOut)}, process.env.SECRET_HOST_TOKEN || "STRIPPED")`] }],
      });
      assert.equal(fs.readFileSync(envOut, 'utf8'), 'STRIPPED');
    } finally {
      if (prevLeak === undefined) delete process.env.SECRET_HOST_TOKEN;
      else process.env.SECRET_HOST_TOKEN = prevLeak;
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
