import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../src/core/config.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { runCli } from '../src/cli/index.js';

describe('Phase 1: Core Foundation', () => {
  it('loads default config safely', () => {
    const cfg = loadConfig({});
    assert.ok(cfg.homeDir.endsWith('.afh'));
    assert.ok(cfg.dbPath.endsWith('afh.sqlite'));
    assert.equal(cfg.logLevel, 'info');
    assert.equal(cfg.logJson, false);
  });

  it('rejects invalid AFH_LOG_LEVEL', () => {
    assert.throws(
      () => loadConfig({ AFH_LOG_LEVEL: 'verbose' }),
      ConfigError
    );
  });

  it('opens in-memory SQLite and runs migrations idempotently', () => {
    const db = openDatabase(':memory:');
    try {
      const first = runMigrations(db);
      assert.ok(first.length >= 1);

      const second = runMigrations(db);
      assert.deepEqual(second, []);
    } finally {
      db.close();
    }
  });

  it('CLI help and version return exit code 0', async () => {
    assert.equal(await runCli(['help']), 0);
    assert.equal(await runCli(['version']), 0);
  });

  it('CLI unknown command returns exit code 1', async () => {
    assert.equal(await runCli(['nonexistent']), 1);
  });
});
