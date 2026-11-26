import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { Verifier } from '../src/verification/verifier.js';

describe('Phase 8: Verification and feedback', () => {
  it('runs verification profile, persists evidence, and classifies failures', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'AFH', rootPath: process.cwd() });
      const task = repos.tasks.create({
        projectId: proj.id,
        title: 'Verify task',
        description: 'Run verification checks',
        type: 'test',
      });
      const run = repos.runs.create(task.id, 'mock');
      const verifier = new Verifier(db);

      // 1. Passing profile
      const passRes = await verifier.runProfile(task.id, run.id, process.cwd(), {
        name: 'basic-pass',
        checks: [
          { name: 'node-ok', command: process.execPath, args: ['-e', 'console.log("ok")'] },
        ],
      });
      assert.equal(passRes.passed, true);
      assert.equal(passRes.record.status, 'passed');
      assert.equal(passRes.checks.length, 1);

      // 2. Failing profile
      const failRes = await verifier.runProfile(task.id, run.id, process.cwd(), {
        name: 'basic-fail',
        checks: [
          { name: 'node-ok', command: process.execPath, args: ['-e', 'process.exit(0)'] },
          { name: 'node-fail', command: process.execPath, args: ['-e', 'console.error("boom"); process.exit(1)'] },
        ],
      });
      assert.equal(failRes.passed, false);
      assert.equal(failRes.record.status, 'failed');
      assert.equal(failRes.checks[1]?.failureClass, 'command_failed');
      assert.ok(failRes.feedback.includes('boom'));

      // 3. Empty profile cannot silently skip
      await assert.rejects(
        () => verifier.runProfile(task.id, run.id, process.cwd(), { name: 'empty', checks: [] }),
        /has no checks/
      );
    } finally {
      db.close();
    }
  });
});
