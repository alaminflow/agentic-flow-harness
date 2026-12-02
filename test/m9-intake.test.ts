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
import { TaskEngine } from '../src/core/task-engine.js';
import { SpecIntakeEngine, parseIntakeJson, IntakeError } from '../src/core/intake.js';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';

const execFileAsync = promisify(execFile);

describe('Milestone 9: Spec Intake (afh intake <file>)', () => {
  it('parses fenced JSON, rejects cycles, and wires tasks + dependencies in SQLite', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m9-'));
    const specPath = path.join(tmpDir, 'SPEC.md');
    fs.writeFileSync(specPath, '# ATS CV Maker\nBuild schema, API, and PDF export.');

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const proj = new ProjectRegistry(db).registerProject('CVMaker', tmpDir);

      // Cycle rejection
      assert.throws(
        () =>
          parseIntakeJson(
            JSON.stringify([
              { key: 't1', title: 'A', description: 'A', type: 'feature', acceptanceCriteria: 'ok', dependsOn: ['t2'] },
              { key: 't2', title: 'B', description: 'B', type: 'feature', acceptanceCriteria: 'ok', dependsOn: ['t1'] },
            ])
          ),
        IntakeError
      );

      const adapter = new MockAgentAdapter(async () => ({
        exitCode: 0,
        output: `Here is your task breakdown:\n\`\`\`json
[
  {
    "key": "t1",
    "title": "Define CV Zod schema",
    "description": "Create CV types and Zod validators",
    "type": "feature",
    "acceptanceCriteria": "Schema unit tests pass",
    "priority": 10,
    "dependsOn": []
  },
  {
    "key": "t2",
    "title": "Build /api/cv CRUD routes",
    "description": "Implement REST endpoints using CV schema",
    "type": "feature",
    "acceptanceCriteria": "API tests pass",
    "priority": 5,
    "dependsOn": ["t1"]
  }
]
\`\`\``,
      }));

      const intake = new SpecIntakeEngine(db);

      // 1. Dry-run writes nothing
      const dry = await intake.intakeFromSpec({
        projectId: proj.id,
        specPath,
        adapter,
        dryRun: true,
      });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.items.length, 2);
      assert.equal(dry.createdTasks.length, 0);
      assert.equal(new TaskEngine(db).listTasks(proj.id).length, 0);

      // 2. Live intake persists tasks + dependencies
      const live = await intake.intakeFromSpec({
        projectId: proj.id,
        specPath,
        adapter,
      });
      assert.equal(live.createdTasks.length, 2);

      const engine = new TaskEngine(db);
      const t1 = live.createdTasks[0]!;
      const t2 = live.createdTasks[1]!;
      assert.equal(engine.getDependencies(t2.id).length, 1);
      assert.equal(engine.getDependencies(t2.id)[0]?.id, t1.id);
      assert.equal(engine.areDependenciesSatisfied(t2.id), false);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports afh intake <file> --dry-run --json via CLI', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m9-cli-'));
    const homeDir = path.join(tmpDir, 'home');
    const repoDir = path.join(tmpDir, 'repo');
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    const agyShim = path.join(binDir, 'agy');
    fs.writeFileSync(
      agyShim,
      `#!/usr/bin/env node
console.log(JSON.stringify({
  response: JSON.stringify([
    { key: "t1", title: "Init DB", description: "Setup SQLite", type: "feature", acceptanceCriteria: "DB passes", dependsOn: [] }
  ])
}));
`,
      { mode: 0o755 }
    );

    const cliPath = path.resolve(process.cwd(), 'dist/src/cli/index.js');
    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      AFH_HOME: homeDir,
      AFH_DB_PATH: path.join(homeDir, 'afh.sqlite'),
    };
    const run = (args: string[]) =>
      execFileAsync(process.execPath, [cliPath, ...args], { cwd: repoDir, env });

    try {
      fs.writeFileSync(path.join(repoDir, 'SPEC.md'), '# App Spec\nBuild SQLite DB.');
      await run(['init', '--json']);

      const dryOut = JSON.parse((await run(['intake', 'SPEC.md', '--dry-run', '--json'])).stdout);
      assert.equal(dryOut.dryRun, true);
      assert.equal(dryOut.items.length, 1);

      const liveOut = JSON.parse((await run(['intake', 'SPEC.md', '--json'])).stdout);
      assert.equal(liveOut.createdTasks.length, 1);
      assert.equal(liveOut.createdTasks[0].title, 'Init DB');

      // G5: Duplicate intake of same spec is rejected unless --replace is passed
      await assert.rejects(() => run(['intake', 'SPEC.md', '--json']));
      const replacedOut = JSON.parse((await run(['intake', 'SPEC.md', '--replace', '--json'])).stdout);
      assert.equal(replacedOut.createdTasks.length, 1);

      // G5: Exceeding --max-tasks is rejected
      await assert.rejects(() => run(['intake', 'SPEC.md', '--replace', '--max-tasks', '0', '--json']));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
