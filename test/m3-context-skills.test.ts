import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { ProjectRegistry } from '../src/core/project-registry.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { MemoryStore } from '../src/core/memory-store.js';
import { retrieveContext, formatContextForPrompt } from '../src/core/context-engine.js';
import { buildExecutionPrompt } from '../src/core/prompt-builder.js';
import { WorkflowRegistry, registerDefaultWorkflows } from '../src/workflows/registry.js';
import { loadSkillsFromDisk } from '../src/workflows/loader.js';

describe('Milestone 3: Real Context, Memory Injection & Modular Skills', () => {
  it('assembles prompt with file contents, approved memories, and disk-loaded skills', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m3-'));
    const homeDir = path.join(tmpDir, 'home');
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(path.join(homeDir, 'skills'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, '.afh', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      fs.writeFileSync(path.join(repoDir, 'src', 'auth.ts'), 'export function verifyToken() { return true; }\n');
      fs.writeFileSync(path.join(repoDir, '.afh', 'skills', 'api-validation.md'), 'Always validate inputs with Zod.');

      const project = new ProjectRegistry(db).registerProject('MyAPI', repoDir);
      const task = new TaskEngine(db).createTask({
        projectId: project.id,
        title: 'Update auth verification',
        description: 'Improve verifyToken',
        type: 'feature',
        acceptanceCriteria: 'Unit tests pass',
      });

      const memStore = new MemoryStore(db);
      const approved = memStore.add('convention', 'Use strict TypeScript ESM imports', 'docs/conventions.md', project.id);
      memStore.approve(approved.id);
      memStore.add('fact', 'Unapproved note should not leak into prompt', 'draft', project.id);

      const wfReg = new WorkflowRegistry();
      registerDefaultWorkflows(wfReg);
      const loadedCount = loadSkillsFromDisk(wfReg, homeDir, repoDir);
      assert.equal(loadedCount, 1);

      const bundle = retrieveContext(repoDir, { query: 'auth', maxBytes: 4096 });
      const contextText = formatContextForPrompt(bundle);
      assert.ok(contextText.includes('export function verifyToken()'));

      const prompt = buildExecutionPrompt({
        project,
        task,
        context: bundle,
        memories: memStore.search('', project.id),
        workflow: wfReg.getWorkflow('feature'),
        skills: wfReg.listSkills(),
      });

      assert.ok(prompt.includes('Use strict TypeScript ESM imports'));
      assert.ok(!prompt.includes('Unapproved note should not leak into prompt'));
      assert.ok(prompt.includes('Always validate inputs with Zod.'));
      assert.ok(prompt.includes('export function verifyToken()'));
      assert.ok(prompt.includes('Acceptance Criteria'));

      // Also verify directory-style SKILL.md loading (agency-style)
      const dirSkillPath = path.join(homeDir, 'skills', 'agency-api-tester');
      fs.mkdirSync(dirSkillPath, { recursive: true });
      fs.writeFileSync(path.join(dirSkillPath, 'SKILL.md'), '# API Tester\nTest all HTTP status codes.');
      const wfReg2 = new WorkflowRegistry();
      loadSkillsFromDisk(wfReg2, homeDir);
      assert.ok(wfReg2.getSkill('agency-api-tester')?.instructions.includes('Test all HTTP status codes.'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
