import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';
import { MetricsCollector } from '../src/core/metrics.js';

describe('Phase 14: Observability and evaluation', () => {
  it('collects accurate system metrics from SQLite', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('AFH', process.cwd());
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Metrics task',
        description: 'Run for metrics',
        type: 'test',
      });

      await new Orchestrator(db).runTask({
        taskId: task.id,
        adapter: new MockAgentAdapter(),
        verificationProfile: {
          name: 'ok',
          checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        },
      });

      const metrics = new MetricsCollector(db).collect();
      assert.equal(metrics.totalTasks, 1);
      assert.equal(metrics.completedTasks, 1);
      assert.equal(metrics.totalRuns, 1);
      assert.equal(metrics.verificationPassRate, 1);
    } finally {
      db.close();
    }
  });
});
