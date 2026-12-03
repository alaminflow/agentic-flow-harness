import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { loadConfig, ConfigError, trustRepoConfig } from '../src/core/config.js';
import { redactSecrets, redactValue } from '../src/core/redact.js';
import { analyzeRepository, ProjectRegistry } from '../src/core/project-registry.js';

describe('Milestone 1: Layered config, redaction & full-stack profiling', () => {
  it('redacts tokens and sensitive keys', () => {
    const masked = redactSecrets('Authorization: Bearer secret-jwt-123 and sk-abcdefghijklmnop1234');
    assert.ok(!masked.includes('secret-jwt-123'));
    assert.ok(!masked.includes('sk-abcdefghijklmnop1234'));
    assert.ok(masked.includes('[REDACTED]'));

    const obj = redactValue({ apiKey: 'my-secret', nested: { token: 'abc', ok: 'visible' } }) as Record<string, any>;
    assert.equal(obj.apiKey, '[REDACTED]');
    assert.equal(obj.nested.token, '[REDACTED]');
    assert.equal(obj.nested.ok, 'visible');
  });

  it('loads layered config (global -> project -> env) and rejects invalid values', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m1-cfg-'));
    const homeDir = path.join(tmpDir, 'home');
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(path.join(repoDir, '.afh'), { recursive: true });

    try {
      fs.writeFileSync(
        path.join(homeDir, 'config.json'),
        JSON.stringify({ defaultAdapter: 'claude', defaultRetryBudget: 3, logLevel: 'warn' })
      );
      fs.writeFileSync(
        path.join(repoDir, '.afh', 'config.json'),
        JSON.stringify({ defaultAdapter: 'opencode', defaultWorkspaceMode: 'in-place' })
      );

      const untrustedCfg = loadConfig({ AFH_HOME: homeDir }, repoDir);
      assert.equal(untrustedCfg.defaultAdapter, 'opencode'); // inert hint still loads
      assert.equal(untrustedCfg.defaultWorkspaceMode, 'worktree'); // in-place blocked until trusted
      assert.equal(untrustedCfg.untrustedRepoConfig, true);

      trustRepoConfig(homeDir, repoDir);
      const cfg = loadConfig({ AFH_HOME: homeDir }, repoDir);
      assert.equal(cfg.defaultAdapter, 'opencode'); // project overrides global
      assert.equal(cfg.defaultRetryBudget, 3); // inherited from global
      assert.equal(cfg.defaultWorkspaceMode, 'in-place');
      assert.equal(cfg.logLevel, 'warn');

      const envOverride = loadConfig({ AFH_HOME: homeDir, AFH_ADAPTER: 'agy' }, repoDir);
      assert.equal(envOverride.defaultAdapter, 'agy');

      assert.throws(
        () => loadConfig({ AFH_HOME: homeDir, AFH_ADAPTER: 'unknown' as any }, repoDir),
        ConfigError
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects full-stack frameworks, package manager, and initializes .afh cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m1-repo-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      fs.writeFileSync(path.join(tmpDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
      fs.writeFileSync(
        path.join(tmpDir, 'package.json'),
        JSON.stringify({
          name: 'fullstack-app',
          scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .', build: 'next build', test: 'vitest run' },
          dependencies: { next: '15.0.0', react: '19.0.0', '@prisma/client': '6.0.0' },
          devDependencies: { vitest: '3.0.0' },
        })
      );
      fs.writeFileSync(path.join(tmpDir, '.gitignore'), 'node_modules/\n');

      const profile = analyzeRepository(tmpDir);
      assert.equal(profile.packageManager, 'pnpm');
      assert.ok(profile.frameworks.includes('nextjs'));
      assert.ok(profile.frameworks.includes('react'));
      assert.ok(profile.frameworks.includes('prisma'));
      assert.equal(profile.suggestedChecks.length, 4);
      assert.deepEqual(profile.suggestedChecks[0], { name: 'typecheck', command: 'pnpm', args: ['typecheck'] });

      const registry = new ProjectRegistry(db);
      const init1 = registry.initProject(tmpDir, { name: 'my-fullstack' });
      assert.equal(init1.createdConfig, true);
      assert.ok(fs.existsSync(init1.configPath));
      assert.ok(fs.readFileSync(path.join(tmpDir, '.gitignore'), 'utf8').includes('.afh/'));

      const init2 = registry.initProject(tmpDir, { name: 'my-fullstack' });
      assert.equal(init2.createdConfig, false);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
 it('does not create a .gitignore on init (keeps landing unblocked, R2)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m1-gitignore-'));
    const db = openDatabase(':memory:');
    try {
      execFileSync('git', ['init', '-q'], { cwd: tmpDir });
      runMigrations(db);
      const registry = new ProjectRegistry(db);
      registry.initProject(tmpDir, { name: 'no-gitignore' });
      assert.equal(fs.existsSync(path.join(tmpDir, '.gitignore')), false);

      fs.writeFileSync(path.join(tmpDir, '.gitignore'), 'node_modules/\n');
      registry.initProject(tmpDir, { name: 'with-gitignore' });
      assert.ok(fs.readFileSync(path.join(tmpDir, '.gitignore'), 'utf8').includes('.afh/'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
