import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from '../src/cli/index.js';

describe('Phase 15: CLI and usability', () => {
  it('supports status and project list commands with in-memory DB', async () => {
    const prev = process.env.AFH_DB_PATH;
    process.env.AFH_DB_PATH = ':memory:';
    try {
      assert.equal(await runCli(['status']), 0);
      assert.equal(await runCli(['project', 'list']), 0);
    } finally {
      if (prev === undefined) {
        delete process.env.AFH_DB_PATH;
      } else {
        process.env.AFH_DB_PATH = prev;
      }
    }
  });
});
