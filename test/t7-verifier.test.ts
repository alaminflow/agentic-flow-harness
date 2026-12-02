import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { Verifier } from '../src/verification/verifier.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

describe('T7: Verifier hardening', () => {
  it('classifies output_overflow, execution_error, and timeout accurately', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T7', rootPath: os.tmpdir() });
      const task = repos.tasks.create({ projectId: proj.id, title: 'Verify', description: 'D', type: 'test' });
      const run = repos.runs.create(task.id, 'mock');
      const verifier = new Verifier(db);

      const res = await verifier.runProfile(task.id, run.id, os.tmpdir(), {
        name: 'classes',
        checks: [
          { name: 'overflow', command: process.execPath, args: ['-e', 'process.stdout.write("a".repeat(11 * 1024 * 1024))'] },
          { name: 'missing', command: 'definitely-nonexistent-binary-xyz-123' },
          { name: 'slow', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 5000)'], timeoutMs: 80 },
        ],
      });

      assert.equal(res.passed, false);
      assert.equal(res.checks.length, 3);
      assert.equal(res.checks[0]?.failureClass, 'output_overflow');
      assert.equal(res.checks[1]?.failureClass, 'execution_error');
      assert.equal(res.checks[2]?.failureClass, 'timeout');
    } finally {
      db.close();
    }
  });

  it('stops after first failure when failFast is true and cancels on AbortSignal', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T7FF', rootPath: os.tmpdir() });
      const task = repos.tasks.create({ projectId: proj.id, title: 'Verify FF', description: 'D', type: 'test' });
      const run = repos.runs.create(task.id, 'mock');
      const verifier = new Verifier(db);

      const ffRes = await verifier.runProfile(task.id, run.id, os.tmpdir(), {
        name: 'fail-fast',
        failFast: true,
        checks: [
          { name: 'first-fail', command: process.execPath, args: ['-e', 'process.exit(1)'] },
          { name: 'second-skip', command: process.execPath, args: ['-e', 'process.exit(0)'] },
        ],
      });
      assert.equal(ffRes.passed, false);
      assert.equal(ffRes.checks.length, 1);

      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      const abortRes = await verifier.runProfile(
        task.id,
        run.id,
        os.tmpdir(),
        {
          name: 'abortable',
          checks: [{ name: 'long', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 5000)'] }],
        },
        { signal: ac.signal }
      );
      assert.equal(abortRes.passed, false);
      assert.equal(abortRes.checks.length, 1);
      assert.equal(abortRes.checks[0]?.failureClass, 'execution_error');

      // D3: SIGTERM-ignoring check is escalated to SIGKILL on process group
      const stubbornRes = await verifier.runProfile(task.id, run.id, os.tmpdir(), {
        name: 'stubborn',
        checks: [
          {
            name: 'ignore-sigterm',
            command: process.execPath,
            args: ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
            timeoutMs: 80,
          },
        ],
      });
      assert.equal(stubbornRes.passed, false);
      assert.equal(stubbornRes.checks[0]?.failureClass, 'timeout');
    } finally {
      db.close();
    }
  });
});
