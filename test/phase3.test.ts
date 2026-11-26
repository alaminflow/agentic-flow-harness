import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { TaskEngine, TaskLifecycleError } from '../src/core/task-engine.js';

describe('Phase 3: Task management and lifecycle', () => {
  it('enforces valid status transitions and records history', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const engine = new TaskEngine(db);

      const proj = repos.projects.create({ name: 'AFH', rootPath: '/tmp/afh' });
      const task = engine.createTask({
        projectId: proj.id,
        title: 'Implement TaskEngine',
        description: 'State machine and dependencies',
        type: 'feature',
      });

      assert.equal(task.status, 'pending');
      engine.transitionStatus(task.id, 'planned');
      engine.transitionStatus(task.id, 'running');
      engine.transitionStatus(task.id, 'verifying');
      const completed = engine.transitionStatus(task.id, 'completed');
      assert.equal(completed.status, 'completed');

      assert.throws(
        () => engine.transitionStatus(task.id, 'running'),
        TaskLifecycleError
      );

      const history = engine.getHistory(task.id);
      assert.equal(history.length, 5);
      assert.equal(history[0]?.event_type, 'task.created');
      assert.equal(history[4]?.event_type, 'task.status_changed');
    } finally {
      db.close();
    }
  });

  it('blocks starting a task until dependencies are completed and rejects cycles', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const engine = new TaskEngine(db);

      const proj = repos.projects.create({ name: 'AFH', rootPath: '/tmp/afh-deps' });
      const t1 = engine.createTask({
        projectId: proj.id,
        title: 'Task 1',
        description: 'Base task',
        type: 'feature',
      });
      const t2 = engine.createTask({
        projectId: proj.id,
        title: 'Task 2',
        description: 'Depends on Task 1',
        type: 'feature',
      });

      engine.addDependency(t2.id, t1.id);
      assert.equal(engine.getDependencies(t2.id).length, 1);

      // Cannot start t2 while t1 is not completed
      assert.throws(
        () => engine.transitionStatus(t2.id, 'running'),
        /unresolved dependencies/
      );

      // Cycle detection: t1 -> t2 would create a cycle
      assert.throws(
        () => engine.addDependency(t1.id, t2.id),
        /cycle/
      );

      // Complete t1, then t2 can start
      engine.transitionStatus(t1.id, 'running');
      engine.transitionStatus(t1.id, 'completed');
      const startedT2 = engine.transitionStatus(t2.id, 'running');
      assert.equal(startedT2.status, 'running');
    } finally {
      db.close();
    }
  });
});
