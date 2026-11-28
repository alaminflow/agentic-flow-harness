import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

describe('Milestone 6: Daily-Driver CLI End-to-End', () => {
  it('runs init, task create, plan, quick, verify, memory, workflow, approve, report, and doctor via CLI', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m6-'));
    const homeDir = path.join(tmpDir, 'afh-home');
    const repoDir = path.join(tmpDir, 'repo');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(repoDir, { recursive: true });

    const cliPath = path.resolve(process.cwd(), 'dist/src/cli/index.js');
    const env = { ...process.env, AFH_HOME: homeDir, AFH_DB_PATH: path.join(homeDir, 'afh.sqlite') };

    const run = (args: string[], cwd = repoDir) =>
      execFileAsync(process.execPath, [cliPath, ...args], { cwd, env });

    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ name: 'cli-test-app', scripts: { test: 'node -e "process.exit(0)"' } })
      );
      await execFileAsync('git', ['add', 'package.json'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

      // 1. init
      const initOut = await run(['init', '--json']);
      const initJson = JSON.parse(initOut.stdout);
      assert.equal(initJson.project.name, 'repo');
      assert.equal(initJson.createdConfig, true);

      // 2. doctor
      const docOut = await run(['doctor', '--json']);
      const docJson = JSON.parse(docOut.stdout);
      assert.ok(Array.isArray(docJson.runtimes));

      // 3. task create & plan
      const createOut = await run(['task', 'create', '--title', 'Add API endpoint', '--type', 'feature', '--json']);
      const taskJson = JSON.parse(createOut.stdout);
      assert.equal(taskJson.status, 'pending');

      const planOut = await run(['plan', taskJson.id.slice(0, 8), '--json']);
      const planJson = JSON.parse(planOut.stdout);
      assert.equal(planJson.suggestedChecks.length, 1);

      // 4. quick with mock adapter (in-place)
      const quickOut = await run(['quick', 'Test quick run', '--adapter', 'mock', '--in-place', '--json']);
      const quickJson = JSON.parse(quickOut.stdout);
      assert.equal(quickJson.status, 'completed');

      // 5. report & logs
      const reportOut = await run(['report', quickJson.runId.slice(0, 8)]);
      assert.ok(reportOut.stdout.includes('AFH Run Report'));

      const logsOut = await run(['logs', '--json']);
      assert.ok(JSON.parse(logsOut.stdout).length > 0);

      // 6. verify standalone
      const verOut = await run(['verify', '--json']);
      assert.equal(JSON.parse(verOut.stdout).passed, true);

      // 7. memory lifecycle
      const memOut = await run(['memory', 'add', 'convention', 'Use Zod', '--json']);
      const memJson = JSON.parse(memOut.stdout);
      await run(['memory', 'approve', memJson.id.slice(0, 8)]);
      const searchOut = await run(['memory', 'search', 'Zod', '--json']);
      assert.equal(JSON.parse(searchOut.stdout).length, 1);

      // 8. workflow & approve list
      const wfOut = await run(['workflow', 'list', '--json']);
      assert.equal(JSON.parse(wfOut.stdout).workflows.length, 10);
      const appOut = await run(['approve', 'list', '--json']);
      assert.deepEqual(JSON.parse(appOut.stdout), []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
