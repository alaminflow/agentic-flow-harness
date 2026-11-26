import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { WorkspaceManager } from '../src/core/workspace-manager.js';

const execFileAsync = promisify(execFile);

describe('Phase 11: Git/workspaces and recovery', () => {
  it('creates a git worktree, tracks diff, and cleans up safely', async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-repo-'));
    const tmpWorktrees = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-wt-'));
    const db = openDatabase(':memory:');

    try {
      await execFileAsync('git', ['init'], { cwd: tmpRepo });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpRepo });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: tmpRepo });
      fs.writeFileSync(path.join(tmpRepo, 'README.md'), '# Test\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: tmpRepo });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tmpRepo });

      runMigrations(db);
      const registry = new ProjectRegistry(db);
      const proj = registry.registerProject('TempRepo', tmpRepo);

      const wsManager = new WorkspaceManager(db, tmpWorktrees);
      const ws = await wsManager.createWorktree(proj.id, tmpRepo, 'afh-test-branch');
      assert.equal(ws.status, 'active');
      assert.ok(fs.existsSync(ws.path));

      fs.writeFileSync(path.join(ws.path, 'README.md'), '# Modified\n');
      const diff = await wsManager.getDiff(ws.id);
      assert.ok(diff.includes('+# Modified'));

      await wsManager.cleanupWorktree(ws.id, tmpRepo);
      assert.equal(fs.existsSync(ws.path), false);
    } finally {
      db.close();
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpWorktrees, { recursive: true, force: true });
    }
  });
});
