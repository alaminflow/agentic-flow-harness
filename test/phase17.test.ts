import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';

describe('Phase 17: Hardening', () => {
  it('handles retry budget exhaustion cleanly and supports SQLite backup/restore', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-hardening-'));
    const dbPath = path.join(tmpDir, 'afh.sqlite');
    const backupPath = path.join(tmpDir, 'afh.backup.sqlite');

    try {
      const db1 = openDatabase(dbPath);
      runMigrations(db1);
      const proj = new ProjectRegistry(db1).registerProject('AFH', process.cwd());
      const task = new TaskEngine(db1).createTask({
        projectId: proj.id,
        title: 'Always fail',
        description: 'Test failure exhaustion',
        type: 'bug-fix',
        retryBudget: 1,
      });

      const failingAdapter = new MockAgentAdapter(async () => ({
        output: '',
        errorOutput: 'persistent failure',
        exitCode: 1,
      }));

      const res = await new Orchestrator(db1).runTask({
        taskId: task.id,
        adapter: failingAdapter,
      });
      assert.equal(res.status, 'failed');
      assert.equal(res.attempts, 2);
      db1.close();

      // Backup and restore
      fs.copyFileSync(dbPath, backupPath);
      const db2 = openDatabase(backupPath);
      const restoredTask = new TaskEngine(db2).getTask(task.id);
      assert.equal(restoredTask?.status, 'failed');
      db2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
