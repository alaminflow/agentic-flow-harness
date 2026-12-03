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
import { TaskEngine } from '../src/core/task-engine.js';

const execFileAsync = promisify(execFile);

describe('Milestone 11: Next-task & Autonomous Queue Runner (afh next / run / auto)', () => {
  it('selects next ready task respecting dependencies and priority', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('Q', process.cwd());
      const engine = new TaskEngine(db);

      const t1 = engine.createTask({ projectId: proj.id, title: 'Base', description: 'Base', type: 'feature', priority: 1 });
      const t2 = engine.createTask({ projectId: proj.id, title: 'Dependent', description: 'Dep', type: 'feature', priority: 100 });
      engine.addDependency(t2.id, t1.id);

      // Even though t2 has higher priority, t1 must be picked first
      assert.equal(engine.getNextReadyTask(proj.id)?.id, t1.id);

      engine.transitionStatus(t1.id, 'running');
      engine.transitionStatus(t1.id, 'completed');
      assert.equal(engine.getNextReadyTask(proj.id)?.id, t2.id);
    } finally {
      db.close();
    }
  });

  it('runs zero-arg `afh run` and `afh auto --land --commit` sequentially across a dependency chain', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m11-'));
    const homeDir = path.join(tmpDir, 'home');
    const binDir = path.join(tmpDir, 'bin');
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });

    // Shim `agy` executable that inspects prompt and creates step1.txt or step2.txt
    const agyShim = path.join(binDir, 'agy');
    fs.writeFileSync(
      agyShim,
      `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const prompt = process.argv[process.argv.indexOf('-p') + 1] || '';
if (prompt.includes('Task: Step 1')) {
  fs.writeFileSync(path.join(process.cwd(), 'step1.txt'), 'done1\\n');
} else if (prompt.includes('Task: Step 2')) {
  if (!fs.existsSync(path.join(process.cwd(), 'step1.txt'))) {
    console.error('step1.txt missing in worktree!');
    process.exit(1);
  }
  fs.writeFileSync(path.join(process.cwd(), 'step2.txt'), 'done2\\n');
} else if (prompt.includes('Task: Step 3')) {
  fs.writeFileSync(path.join(process.cwd(), 'step3.txt'), 'done3\\n');
}
console.log(JSON.stringify({ conversation_id: 'conv_m11', status: 'SUCCESS', response: 'ok' }));
`,
      { mode: 0o755 }
    );

    const cliPath = path.resolve(process.cwd(), 'dist/src/cli/index.js');
    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      AFH_HOME: homeDir,
      AFH_DB_PATH: path.join(homeDir, 'afh.sqlite'),
    };
    const run = (args: string[]) =>
      execFileAsync(process.execPath, [cliPath, ...args], { cwd: repoDir, env });

    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'dev@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'SoloDev'], { cwd: repoDir });
      fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo\n');
      await execFileAsync('git', ['add', '.'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

      await run(['init', '--json']);
      if (!fs.existsSync(path.join(repoDir, '.gitignore'))) {
        fs.writeFileSync(path.join(repoDir, '.gitignore'), 'node_modules/\n');
      }
      fs.writeFileSync(
        path.join(repoDir, '.afh', 'config.json'),
        JSON.stringify({ verificationChecks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }] }),
        'utf8'
      );
      await run(['trust', '--json']);
      await execFileAsync('git', ['add', '.gitignore'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'chore: ignore .afh'], { cwd: repoDir });

      const t1 = JSON.parse((await run(['task', 'create', '--title', 'Step 1', '--type', 'feature', '--json'])).stdout);
      await run(['task', 'create', '--title', 'Step 2', '--type', 'feature', '--depend', t1.id.slice(0, 8), '--json']);
      await run(['task', 'create', '--title', 'Step 3', '--type', 'feature', '--json']);

      // `afh next` points to Step 1
      const nextOut = JSON.parse((await run(['next', '--json'])).stdout);
      assert.equal(nextOut.title, 'Step 1');

      // Zero-arg `afh run` executes Step 1 without needing an ID
      const run1 = JSON.parse((await run(['run', '--json'])).stdout);
      assert.equal(run1.status, 'completed');
      await run(['land', run1.runId.slice(0, 8), '--commit']);

      // `afh auto --land --commit` runs remaining Step 2 (sees step1.txt!) and Step 3 automatically
      const autoOut = JSON.parse((await run(['auto', '--land', '--commit', '--json'])).stdout);
      assert.equal(autoOut.processed, 2);
      assert.equal(autoOut.stopReason, 'queue_empty');
      assert.ok(fs.existsSync(path.join(repoDir, 'step1.txt')));
      assert.ok(fs.existsSync(path.join(repoDir, 'step2.txt')));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('propagates blocked status to dependents on failure and unblocks on completion (F4)', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('QBlocked', process.cwd());
      const engine = new TaskEngine(db);

      const a = engine.createTask({ projectId: proj.id, title: 'Task A', description: 'D', type: 'feature' });
      const b = engine.createTask({ projectId: proj.id, title: 'Task B', description: 'D', type: 'feature' });
      const c = engine.createTask({ projectId: proj.id, title: 'Task C', description: 'D', type: 'feature' });
      engine.addDependency(b.id, a.id);
      engine.addDependency(c.id, b.id);

      engine.transitionStatus(a.id, 'running');
      engine.transitionStatus(a.id, 'failed', 'boom');

      assert.equal(engine.getTask(b.id)?.status, 'blocked');
      assert.equal(engine.getTask(c.id)?.status, 'blocked');
      assert.equal(engine.getNextReadyTask(proj.id), undefined);

      engine.transitionStatus(a.id, 'running');
      engine.transitionStatus(a.id, 'completed');
      assert.equal(engine.getTask(b.id)?.status, 'pending');
      assert.equal(engine.getTask(c.id)?.status, 'pending');
      assert.equal(engine.getNextReadyTask(proj.id)?.id, b.id);
    } finally {
      db.close();
    }
  });
});
