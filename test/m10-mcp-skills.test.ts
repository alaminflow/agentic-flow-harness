import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpRegistry } from '../src/mcp/registry.js';
import { buildExecutionPrompt } from '../src/core/prompt-builder.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { retrieveContext } from '../src/core/context-engine.js';

describe('Milestone 10: MCP Registry, Sync & Prompt Injection', () => {
  it('manages global/project MCP templates and syncs without clobbering existing servers', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m10-'));
    const homeDir = path.join(tmpDir, 'home');
    const repoDir = path.join(tmpDir, 'repo');
    const targetCfg = path.join(tmpDir, 'mcp_config.json');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(
      targetCfg,
      JSON.stringify({ mcpServers: { existingServer: { command: 'node', args: ['keep.js'] } } })
    );

    try {
      const reg = new McpRegistry(homeDir, repoDir);
      reg.addFromTemplate('context7', 'global');
      reg.addFromTemplate('playwright', 'project');

      const enabled = reg.listEnabledServers();
      assert.equal(enabled.length, 2);

      const syncRes = reg.syncToRuntimeConfig(targetCfg);
      assert.deepEqual(syncRes.synced.sort(), ['context7', 'playwright']);

      const syncedFile = JSON.parse(fs.readFileSync(targetCfg, 'utf8'));
      assert.ok(syncedFile.mcpServers.existingServer);
      assert.ok(syncedFile.mcpServers.context7);
      assert.ok(syncedFile.mcpServers.playwright);

      assert.equal(reg.removeServer('playwright', 'project'), true);
      assert.equal(reg.listEnabledServers().length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('injects enabled MCP servers into execution prompt', () => {
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('AFH', process.cwd());
      const task = new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Test MCP prompt',
        description: 'Verify MCP servers appear in prompt',
        type: 'feature',
      });
      const prompt = buildExecutionPrompt({
        project: proj,
        task,
        context: retrieveContext(process.cwd(), { maxBytes: 512, maxFiles: 1 }),
        mcpServers: [{ name: 'context7', description: 'Live docs' }],
      });
      assert.ok(prompt.includes('## Available MCP Servers'));
      assert.ok(prompt.includes('context7'));
    } finally {
      db.close();
    }
  });
});
