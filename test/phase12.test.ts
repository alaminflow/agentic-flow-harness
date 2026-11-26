import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { SourceManager } from '../src/research/source-manager.js';

describe('Phase 12: Research and external integrations', () => {
  it('preserves sources with checksums and writes citation-backed artifact', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-res-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('AFH', process.cwd());
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Research SQLite WAL',
        description: 'Document WAL mode',
        type: 'research',
      });

      const sm = new SourceManager(db);
      const src = sm.createSource(
        'https://sqlite.org/wal.html',
        'SQLite WAL Mode',
        'WAL provides more concurrency as readers do not block writers.'
      );
      const artifact = sm.writeCitationReport(
        task.id,
        tmpDir,
        'SQLite WAL Research',
        'WAL mode is enabled by default in AFH.',
        [src]
      );

      assert.equal(artifact.kind, 'research_report');
      const content = fs.readFileSync(artifact.path, 'utf8');
      assert.ok(content.includes('SQLite WAL Mode'));
      assert.ok(content.includes(src.checksum));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
