import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { ToolRegistry } from '../src/tools/registry.js';
import { registerBuiltinTools } from '../src/tools/builtin-tools.js';

describe('Phase 6: Tool registry and execution', () => {
  it('registers, lists, validates, and executes builtin tools with SQLite logging', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'AFH', rootPath: process.cwd() });
      const task = repos.tasks.create({
        projectId: proj.id,
        title: 'Tool test',
        description: 'Run tools',
        type: 'test',
      });
      const run = repos.runs.create(task.id, 'mock');

      const registry = new ToolRegistry(db);
      registerBuiltinTools(registry);

      const tools = registry.list();
      assert.equal(tools.length, 3);

      // Valid fs.read_file
      const readRes = await registry.execute<{ path: string; content: string }>(
        'fs.read_file',
        { path: 'package.json', maxBytes: 512 },
        { workingDirectory: path.resolve(process.cwd()), runId: run.id }
      );
      assert.equal(readRes.success, true);
      assert.ok(readRes.output?.content.includes('"name": "afh"'));

      // Path traversal blocked
      const escapeRes = await registry.execute(
        'fs.read_file',
        { path: '../../etc/passwd' },
        { workingDirectory: path.resolve(process.cwd()), runId: run.id }
      );
      assert.equal(escapeRes.success, false);
      assert.ok(escapeRes.error?.includes('escapes workspace boundary'));

      // Validation error
      const invalidRes = await registry.execute(
        'fs.read_file',
        { path: '' },
        { workingDirectory: path.resolve(process.cwd()) }
      );
      assert.equal(invalidRes.success, false);

      // Verify tool_calls table logged both calls with runId
      const rows = db
        .prepare('SELECT tool_name, status FROM tool_calls WHERE run_id = ? ORDER BY created_at ASC')
        .all(run.id) as Array<{ tool_name: string; status: string }>;
      assert.equal(rows.length, 2);
      assert.equal(rows[0]?.status, 'completed');
      assert.equal(rows[1]?.status, 'failed');
    } finally {
      db.close();
    }
  });
});
