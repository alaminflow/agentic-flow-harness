import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from '../src/cli/index.js';

describe('Phase 15: CLI and usability', () => {
  it('supports status and projects commands with in-memory DB', () => {
    const prev = process.env.AFH_DB_PATH;
    process.env.AFH_DB_PATH = ':memory:';
    try {
      assert.equal(runCli(['status']), 0);
      assert.equal(runCli(['projects']), 0);
    } finally {
      if (prev === undefined) {
        delete process.env.AFH_DB_PATH;
      } else {
        process.env.AFH_DB_PATH = prev;
      }
    }
  });
});
