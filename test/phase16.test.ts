import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createUiServer } from '../src/ui/server.js';

describe('Phase 16: Optional UI', () => {
  it('serves /api/status and /api/projects from core services', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const server = createUiServer(db);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${addr.port}`;

      const statusRes = await fetch(`${base}/api/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as { totalTasks: number };
      assert.equal(statusJson.totalTasks, 0);

      const projRes = await fetch(`${base}/api/projects`);
      assert.equal(projRes.status, 200);
      const projJson = (await projRes.json()) as unknown[];
      assert.equal(projJson.length, 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });
});
