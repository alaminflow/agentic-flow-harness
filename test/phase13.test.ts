import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { MemoryStore } from '../src/core/memory-store.js';

describe('Phase 13: Memory and knowledge', () => {
  it('supports memory creation, approval, search, export, and deletion', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const store = new MemoryStore(db);

      const entry = store.add('decision', 'Use SQLite WAL mode for local concurrency', 'ADR-0001');
      assert.equal(entry.approved, 0);

      store.approve(entry.id);
      const results = store.search('WAL');
      assert.equal(results.length, 1);
      assert.equal(results[0]?.approved, 1);

      assert.equal(store.exportAll().length, 1);
      store.delete(entry.id);
      assert.equal(store.exportAll().length, 0);
    } finally {
      db.close();
    }
  });
});
