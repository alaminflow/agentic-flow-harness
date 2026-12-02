import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadConfig, ConfigError } from '../src/core/config.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { runCli } from '../src/cli/index.js';

const execFileAsync = promisify(execFile);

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

  it('handles 8 concurrent CLI invocations on a fresh SQLite DB without locking or migration races (J1)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-p1-race-'));
    const cliPath = path.resolve(process.cwd(), 'dist/src/cli/index.js');
    const env = { ...process.env, AFH_HOME: tmpDir, AFH_DB_PATH: path.join(tmpDir, 'afh.sqlite') };
    try {
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          execFileAsync(process.execPath, [cliPath, 'status', '--json'], { env })
        )
      );
      for (const r of results) {
        const parsed = JSON.parse(r.stdout);
        assert.equal(typeof parsed.totalTasks, 'number');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects unknown CLI flags with exit 2 and handles invalid DB path gracefully (G2, G3)', async () => {
    assert.equal(await runCli(['intake', 'spec.md', '--dryrun']), 2);
    assert.equal(await runCli(['task', 'list', '--jsno']), 2);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-p1-baddb-'));
    const cliPath = path.resolve(process.cwd(), 'dist/src/cli/index.js');
    try {
      let exitCode = 0;
      try {
        await execFileAsync(process.execPath, [cliPath, 'doctor'], {
          env: { ...process.env, AFH_HOME: tmpDir, AFH_DB_PATH: tmpDir },
        });
      } catch (err) {
        exitCode = (err as { code?: number }).code ?? 1;
      }
      assert.equal(exitCode, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
