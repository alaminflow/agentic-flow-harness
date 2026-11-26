import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, withTransaction } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

describe('Phase 2: Data models and persistence', () => {
  it('supports CRUD for projects, tasks, runs, and events', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);

      const project = repos.projects.create({
        name: 'AFH',
        rootPath: '/home/asf/Harness/AFH',
        description: 'Engineering harness',
      });
      assert.equal(project.name, 'AFH');

      const task = repos.tasks.create({
        projectId: project.id,
        title: 'Build Phase 2',
        description: 'Implement SQLite repositories',
        type: 'feature',
        priority: 10,
      });
      assert.equal(task.status, 'pending');

      const updatedTask = repos.tasks.updateStatus(task.id, 'running');
      assert.equal(updatedTask?.status, 'running');

      const run1 = repos.runs.create(task.id, 'opencode');
      assert.equal(run1.attempt, 1);
      const run2 = repos.runs.create(task.id, 'opencode');
      assert.equal(run2.attempt, 2);

      const running = repos.runs.updateStatus(run1.id, 'running');
      assert.ok(running?.started_at);

      const event = repos.events.append('task.started', { attempt: 1 }, { taskId: task.id, runId: run1.id });
      assert.equal(event.event_type, 'task.started');
      assert.equal(repos.events.listByTask(task.id).length, 1);
    } finally {
      db.close();
    }
  });

  it('enforces foreign key constraints', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      assert.throws(() => {
        repos.tasks.create({
          projectId: 'nonexistent-project',
          title: 'Orphan',
          description: 'Should fail',
          type: 'bug-fix',
        });
      });
    } finally {
      db.close();
    }
  });

  it('rolls back transactions on error', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);

      assert.throws(() => {
        withTransaction(db, () => {
          repos.projects.create({ name: 'Temp', rootPath: '/tmp/temp-proj' });
          throw new Error('Simulated failure');
        });
      }, /Simulated failure/);

      assert.equal(repos.projects.list().length, 0);
    } finally {
      db.close();
    }
  });

  it('persists data across database close and reopen', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-phase2-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');

    try {
      const db1 = openDatabase(dbPath);
      runMigrations(db1);
      const repos1 = createRepositories(db1);
      const proj = repos1.projects.create({ name: 'PersistTest', rootPath: '/tmp/persist' });
      db1.close();

      const db2 = openDatabase(dbPath);
      const repos2 = createRepositories(db2);
      const found = repos2.projects.findById(proj.id);
      assert.equal(found?.name, 'PersistTest');
      db2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
