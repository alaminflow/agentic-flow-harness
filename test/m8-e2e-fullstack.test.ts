import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

describe('Milestone 8: Full-Stack Benchmark E2E Workflow via CLI', () => {
  it('completes full solo-engineer workflow: init -> quick (worktree + retry + verify) -> diff -> land -> report', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m8-e2e-'));
    const homeDir = path.join(tmpDir, 'afh-home');
    const binDir = path.join(tmpDir, 'bin');
    const repoDir = path.join(tmpDir, 'fullstack-app');
    const stateFile = path.join(tmpDir, 'shim-attempt.txt');

    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'api'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'web'), { recursive: true });

    // Create a realistic `opencode` shim executable on PATH that fixes the bug on attempt 2 using feedback
    const opencodeShim = path.join(binDir, 'opencode');
    fs.writeFileSync(
      opencodeShim,
      `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const prompt = process.argv[process.argv.length - 1] || '';
const stateFile = ${JSON.stringify(stateFile)};
const count = fs.existsSync(stateFile) ? Number(fs.readFileSync(stateFile, 'utf8')) + 1 : 1;
fs.writeFileSync(stateFile, String(count));

const target = path.join(process.cwd(), 'api', 'calc.mjs');
if (count === 1) {
  // Attempt 1 introduces an off-by-one bug
  fs.writeFileSync(target, 'export function total(price, tax) { return price; }\\n');
  console.log(JSON.stringify({ type: 'text', sessionID: 'ses_e2e_1', part: { text: 'Attempt 1 edited api/calc.mjs' } }));
} else {
  // Attempt 2 sees verification failure feedback and fixes it!
  if (!prompt.includes('Expected 110')) process.exit(2);
  fs.writeFileSync(target, 'export function total(price, tax) { return price + tax; }\\n');
  console.log(JSON.stringify({ type: 'text', sessionID: 'ses_e2e_1', part: { text: 'Attempt 2 fixed api/calc.mjs' } }));
}
`,
      { mode: 0o755 }
    );

    const cliPath = path.resolve(process.cwd(), 'dist/src/cli/index.js');
    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      AFH_HOME: homeDir,
      AFH_DB_PATH: path.join(homeDir, 'afh.sqlite'),
      AFH_OPENCODE_MODE: 'cli',
    };
    const run = (args: string[]) =>
      execFileAsync(process.execPath, [cliPath, ...args], { cwd: repoDir, env });

    try {
      await execFileAsync('git', ['init'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.email', 'dev@example.com'], { cwd: repoDir });
      await execFileAsync('git', ['config', 'user.name', 'SoloDev'], { cwd: repoDir });

      fs.writeFileSync(path.join(repoDir, 'api', 'calc.mjs'), 'export function total(price, tax) { return 0; }\n');
      fs.writeFileSync(path.join(repoDir, 'web', 'App.tsx'), 'export const App = () => null;\n');
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        JSON.stringify({
          name: 'fullstack-app',
          dependencies: { react: '19.0.0', express: '5.0.0' },
          scripts: {
            test: 'node -e "import(\'./api/calc.mjs\').then(m => { if (m.total(100, 10) !== 110) { console.error(\'Expected 110\'); process.exit(1); } })"',
          },
        })
      );
      await execFileAsync('git', ['add', '.'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'initial fullstack repo'], { cwd: repoDir });

      // 1. Initialize project & commit .gitignore
      if (!fs.existsSync(path.join(repoDir, '.gitignore'))) {
        fs.writeFileSync(path.join(repoDir, '.gitignore'), 'node_modules/\n');
      }
      const initRes = JSON.parse((await run(['init', '--json'])).stdout);
      assert.ok(initRes.profile.frameworks.includes('react'));
      assert.ok(initRes.profile.frameworks.includes('express'));
      await execFileAsync('git', ['add', '.gitignore'], { cwd: repoDir });
      await execFileAsync('git', ['commit', '-m', 'chore: ignore .afh'], { cwd: repoDir });

      // 2. Run `afh quick` with opencode shim + worktree + auto verification + retry
      const quickRes = JSON.parse((await run(['quick', 'Fix total(price, tax) in api/calc.mjs', '--adapter', 'opencode', '--json'])).stdout);
      assert.equal(quickRes.status, 'completed');
      assert.equal(quickRes.attempts, 2);
      assert.ok(quickRes.workspaceId);

      // Main branch untouched before landing
      assert.ok(fs.readFileSync(path.join(repoDir, 'api', 'calc.mjs'), 'utf8').includes('return 0'));

      // 3. Inspect diff via `afh diff`
      const diffRes = JSON.parse((await run(['diff', quickRes.runId.slice(0, 8), '--json'])).stdout);
      assert.ok(diffRes.diff.includes('return price + tax'));

      // 4. Land verified changes onto main repo via `afh land`
      const landRes = JSON.parse((await run(['land', quickRes.runId.slice(0, 8), '--json'])).stdout);
      assert.equal(landRes.applied, true);
      assert.ok(fs.readFileSync(path.join(repoDir, 'api', 'calc.mjs'), 'utf8').includes('return price + tax'));

      // 5. Inspect Markdown report & metrics
      const reportOut = (await run(['report', quickRes.runId.slice(0, 8)])).stdout;
      assert.ok(reportOut.includes('PASSED'));
      const statusRes = JSON.parse((await run(['status'])).stdout);
      assert.equal(statusRes.completedTasks, 1);
      assert.equal(statusRes.verificationPassRate, 0.5); // 1 failed + 1 passed
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
