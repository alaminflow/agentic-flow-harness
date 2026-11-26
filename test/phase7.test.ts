import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { PolicyEngine } from '../src/policy/policy-engine.js';
import { ToolRegistry } from '../src/tools/registry.js';
import { registerBuiltinTools } from '../src/tools/builtin-tools.js';

describe('Phase 7: Permissions, safety and isolation', () => {
  it('enforces allow, deny, and require_approval policies with audit trail', async () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'AFH', rootPath: process.cwd() });
      const task = repos.tasks.create({
        projectId: proj.id,
        title: 'Policy test',
        description: 'Verify policy engine',
        type: 'test',
      });
      const run = repos.runs.create(task.id, 'mock');

      const policy = new PolicyEngine(db);
      const registry = new ToolRegistry(db, policy);
      registerBuiltinTools(registry);

      const workDir = path.resolve(process.cwd());

      // 1. Read-only tool is allowed by default
      const readRes = await registry.execute(
        'fs.read_file',
        { path: 'package.json', maxBytes: 128 },
        { workingDirectory: workDir, runId: run.id }
      );
      assert.equal(readRes.success, true);

      // 2. Dangerous command is denied
      const denyRes = await registry.execute(
        'terminal.exec',
        { command: 'rm', args: ['-rf', '/'] },
        { workingDirectory: workDir, runId: run.id }
      );
      assert.equal(denyRes.success, false);
      assert.ok(denyRes.error?.includes('Policy denied'));

      // 3. Exec tool requires approval
      const unapprovedRes = await registry.execute(
        'terminal.exec',
        { command: 'echo', args: ['hello'] },
        { workingDirectory: workDir, runId: run.id }
      );
      assert.equal(unapprovedRes.success, false);
      assert.ok(unapprovedRes.error?.includes('Approval required'));

      // 4. Request and grant approval, then execute
      const approval = policy.requestApproval(run.id, 'Run echo hello');
      assert.equal(approval.status, 'pending');
      policy.decideApproval(approval.id, 'approved', 'solo-engineer');

      const approvedRes = await registry.execute<{ stdout: string }>(
        'terminal.exec',
        { command: 'echo', args: ['hello'] },
        { workingDirectory: workDir, runId: run.id, approvalId: approval.id }
      );
      assert.equal(approvedRes.success, true);
      assert.equal(approvedRes.output?.stdout.trim(), 'hello');
    } finally {
      db.close();
    }
  });
});
