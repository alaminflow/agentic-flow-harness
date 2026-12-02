import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';

describe('Phase 9: Orchestration and autonomous loop', () => {
  it('completes a bounded task end-to-end with verification', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const registry = new ProjectRegistry(db);
      const proj = registry.registerProject('AFH', process.cwd());

      const taskEngine = new TaskEngine(db);
      const task = taskEngine.createTask({
        projectId: proj.id,
        title: 'E2E task',
        description: 'Run end-to-end orchestration',
        type: 'feature',
      });

      const orchestrator = new Orchestrator(db);
      const result = await orchestrator.runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });

      assert.equal(result.status, 'completed');
      assert.equal(result.attempts, 1);
      assert.equal(taskEngine.getTask(task.id)?.status, 'completed');
    } finally {
      db.close();
    }
  });

  it('retries with verification feedback and succeeds on second attempt', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const registry = new ProjectRegistry(db);
      const proj = registry.registerProject('AFH', process.cwd());

      const taskEngine = new TaskEngine(db);
      const task = taskEngine.createTask({
        projectId: proj.id,
        title: 'Retry task',
        description: 'Fail first, succeed second',
        type: 'bug-fix',
        retryBudget: 1,
      });

      let callCount = 0;
      const adapter = new MockAgentAdapter(async (req) => {
        callCount++;
        if (callCount === 1) {
          return { output: 'attempt 1', exitCode: 1, errorOutput: 'first failure' };
        }
        assert.ok(req.prompt.includes('first failure'));
        return { output: 'attempt 2 fixed', exitCode: 0 };
      });

      const orchestrator = new Orchestrator(db);
      const result = await orchestrator.runTask({
        taskId: task.id,
        adapter,
        verificationProfile: {
          name: 'node-check',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });

      assert.equal(result.status, 'completed');
      assert.equal(result.attempts, 2);
    } finally {
      db.close();
    }
  });
});
