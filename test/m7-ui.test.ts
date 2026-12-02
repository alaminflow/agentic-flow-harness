import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { PolicyEngine } from '../src/policy/policy-engine.js';
import { createUiServer } from '../src/ui/server.js';

describe('Milestone 7: Local Web Dashboard & API', () => {
  it('serves dashboard HTML, task creation, run inspection, approvals, and memory APIs', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const proj = new ProjectRegistry(db).registerProject('AFH', process.cwd());
    const repos = createRepositories(db);
    const server = createUiServer(db);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${addr.port}`;

      // 1. HTML Dashboard
      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes('AlaminFlow Engineering Harness'));

      // 2. POST /api/tasks & GET /api/tasks
      const createRes = await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: proj.id, title: 'UI created task', type: 'feature' }),
      });
      assert.equal(createRes.status, 201);
      const createdTask = (await createRes.json()) as { id: string; title: string };
      assert.equal(createdTask.title, 'UI created task');

      const tasksRes = await fetch(`${base}/api/tasks?projectId=${proj.id}`);
      const tasksList = (await tasksRes.json()) as unknown[];
      assert.equal(tasksList.length, 1);

      // 3. Run & approval flow
      const run = repos.runs.create(createdTask.id, 'opencode');
      const policy = new PolicyEngine(db);
      const approval = policy.requestApproval(run.id, 'Run deploy check');

      const runDetailRes = await fetch(`${base}/api/runs/${run.id}`);
      assert.equal(runDetailRes.status, 200);
      const runDetail = (await runDetailRes.json()) as { run: { id: string } };
      assert.equal(runDetail.run.id, run.id);

      const decideRes = await fetch(`${base}/api/approvals/${approval.id}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approved' }),
      });
      assert.equal(decideRes.status, 200);
      const decided = (await decideRes.json()) as { status: string };
      assert.equal(decided.status, 'approved');

      // 4. Memory & 404
      const memRes = await fetch(`${base}/api/memory`);
      assert.equal(memRes.status, 200);
      const missingRes = await fetch(`${base}/api/runs/nonexistent`);
      assert.equal(missingRes.status, 404);

      const statusRes2 = await fetch(`${base}/api/status`);
      const statusJson2 = (await statusRes2.json()) as { verificationPassRate: number; cancelledTasks: number };
      assert.equal(statusJson2.verificationPassRate, 0);
      assert.equal(statusJson2.cancelledTasks, 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });
});
