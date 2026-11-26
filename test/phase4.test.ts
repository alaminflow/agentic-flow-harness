import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry, ProjectRegistryError } from '../src/core/project-registry.js';
import { retrieveContext } from '../src/core/context-engine.js';

describe('Phase 4: Project registry and context engine', () => {
  it('validates paths and registers AFH repository with profile', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const registry = new ProjectRegistry(db);

      assert.throws(
        () => registry.registerProject('Missing', '/nonexistent/path/xyz'),
        ProjectRegistryError
      );

      const afhRoot = path.resolve(process.cwd());
      const project = registry.registerProject('AFH', afhRoot, 'Self');
      assert.equal(project.name, 'AFH');
      assert.ok(project.profile_json);

      const profile = JSON.parse(project.profile_json);
      assert.equal(profile.hasGit, true);
      assert.ok(profile.manifests.includes('package.json'));
      assert.ok(profile.manifests.includes('tsconfig.json'));
      assert.ok(profile.testDirs.includes('test'));
    } finally {
      db.close();
    }
  });

  it('retrieves bounded context with provenance and respects maxBytes', () => {
    const afhRoot = path.resolve(process.cwd());
    const bundle = retrieveContext(afhRoot, {
      query: 'task-engine',
      maxBytes: 2048,
      maxFiles: 3,
    });

    assert.ok(bundle.totalBytes <= 2048);
    assert.ok(bundle.items.length <= 3);
    assert.ok(bundle.items.length > 0);
    assert.ok(bundle.items[0]?.relativePath.includes('task-engine'));
    assert.ok(bundle.items[0]?.reason.includes('matches query'));
  });
});
