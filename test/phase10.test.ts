import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { trustRepoConfig } from '../src/core/config.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';
import {
  WorkflowRegistry,
  registerDefaultWorkflows,
} from '../src/workflows/registry.js';

describe('Phase 10: Workflow and skills', () => {
  it('registers default workflows and skills and executes through Orchestrator', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-p10-'));
    fs.mkdirSync(path.join(tmpDir, '.afh'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.afh', 'config.json'),
      JSON.stringify({ verificationChecks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }] }),
      'utf8'
    );
    const homeDir = path.join(tmpDir, 'afh-home');
    trustRepoConfig(homeDir, tmpDir);
    const prevHome = process.env.AFH_HOME;
    process.env.AFH_HOME = homeDir;
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const registry = new ProjectRegistry(db);
      const proj = registry.registerProject('AFH', tmpDir);

      const taskEngine = new TaskEngine(db);
      const task = taskEngine.createTask({
        projectId: proj.id,
        title: 'Run feature workflow',
        description: 'Execute via WorkflowRegistry',
        type: 'feature',
      });

      const wfRegistry = new WorkflowRegistry();
      registerDefaultWorkflows(wfRegistry);
      assert.equal(wfRegistry.listWorkflows().length, 10);

      wfRegistry.registerSkill({
        name: 'ts-strict',
        description: 'TypeScript strictness guidelines',
        instructions: 'Always use strict types.',
      });
      assert.equal(wfRegistry.listSkills().length, 1);

      const orchestrator = new Orchestrator(db);
      const result = await wfRegistry.executeWorkflow(
        'feature',
        task.id,
        new MockAgentAdapter(),
        orchestrator
      );
      assert.equal(result.status, 'completed');
    } finally {
      process.env.AFH_HOME = prevHome;
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
