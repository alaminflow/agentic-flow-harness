import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from '../src/cli/args.js';
import { handleAuto, handleTask, handleVerify } from '../src/cli/commands.js';
import { loadConfig, trustRepoConfig } from '../src/core/config.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

describe('T4: Parallel-auto safety & post-land verification', () => {
  it('rejects parallel > 1 with --in-place (exit code 2)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t4-parallel-'));
    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      repos.projects.create({ name: 'T4Par', rootPath: tmpDir });
      const cfg = loadConfig(process.env, tmpDir);

      const code = await handleAuto({
        db,
        config: cfg,
        cwd: tmpDir,
        args: parseArgs(['auto', '--parallel', '3', '--in-place']),
        json: false,
      });
      assert.equal(code, 2);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 1 and prints undo hints when post-land verification fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t4-postland-'));
    const repoDir = path.join(tmpDir, 'repo');
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(repoDir);
    fs.mkdirSync(binDir);

    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, '.afh'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, '.afh', 'config.json'),
      JSON.stringify({
        verificationChecks: [
          { name: 'post-check', command: 'node', args: ['-e', 'process.exit(require("fs").existsSync("landed.txt") ? 1 : 0)'] },
        ],
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'init\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const agyShim = path.join(binDir, 'agy');
    fs.writeFileSync(
      agyShim,
      `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(process.cwd(), 'landed.txt'), 'boom\\n');
console.log(JSON.stringify({ conversation_id: 'conv_t4', status: 'SUCCESS', response: 'ok' }));
`,
      { mode: 0o755 }
    );

    const prevPath = process.env.PATH;
    const prevHome = process.env.AFH_HOME;
    process.env.PATH = `${binDir}:${prevPath ?? ''}`;
    const db = openDatabase(':memory:');
    let stderrOutput = '';
    const origErrWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrOutput += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stderr.write;

    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T4Post', rootPath: repoDir });
      new TaskEngine(db).createTask({
        projectId: proj.id,
        title: 'Create landed.txt',
        description: 'Creates landed.txt which fails post-land verify',
        type: 'feature',
      });

      const cfg = loadConfig(process.env, repoDir);
      // Note: inside worktree, landed.txt is created AFTER verification? Wait: in worktree verification runs AFTER agent creates landed.txt!
      // Let's make the check pass in worktree (when .git is a file) and fail in main repo (when .git is a directory) to simulate a post-land integration failure!
      fs.writeFileSync(
        path.join(repoDir, '.afh', 'config.json'),
        JSON.stringify({
          verificationChecks: [
            { name: 'post-check', command: 'node', args: ['-e', 'const fs=require("fs"); process.exit(fs.statSync(".git").isDirectory() && fs.existsSync("landed.txt") ? 1 : 0)'] },
          ],
        }),
        'utf8'
      );
      execFileSync('git', ['add', '.afh/config.json'], { cwd: repoDir });
      execFileSync('git', ['commit', '-m', 'update check'], { cwd: repoDir });
      process.env.AFH_HOME = tmpDir;
      trustRepoConfig(tmpDir, repoDir);

      const cfg2 = loadConfig(process.env, repoDir);
      const code = await handleAuto({
        db,
        config: cfg2,
        cwd: repoDir,
        args: parseArgs(['auto', '--adapter', 'agy', '--land', '--commit']),
        json: false,
      });

      assert.equal(code, 1);
      assert.ok(stderrOutput.includes('POST-LAND VERIFICATION FAILED'));
      assert.ok(stderrOutput.includes('afh undo '));
    } finally {
      process.env.AFH_HOME = prevHome;
      process.stderr.write = origErrWrite;
      process.env.PATH = prevPath;
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('hides Standalone verification tasks from default task list unless --all is passed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t4-tasklist-'));
    fs.mkdirSync(path.join(tmpDir, '.afh'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.afh', 'config.json'),
      JSON.stringify({ verificationChecks: [{ name: 'ok', command: 'node', args: ['-e', 'process.exit(0)'] }] }),
      'utf8'
    );

    const db = openDatabase(':memory:');
    let stdoutBuf = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutBuf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;

    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'T4List', rootPath: tmpDir });
      new TaskEngine(db).createTask({ projectId: proj.id, title: 'Real feature', description: 'D', type: 'feature' });

      trustRepoConfig(tmpDir, tmpDir);
      const cfg = loadConfig({ ...process.env, AFH_HOME: tmpDir }, tmpDir);
      await handleVerify({ db, config: cfg, cwd: tmpDir, args: parseArgs(['verify']), json: false });

      stdoutBuf = '';
      await handleTask({ db, config: cfg, cwd: tmpDir, args: parseArgs(['task', 'list', '--json']), json: true });
      const defaultList = JSON.parse(stdoutBuf) as Array<{ title: string }>;
      assert.equal(defaultList.length, 1);
      assert.equal(defaultList[0]?.title, 'Real feature');

      stdoutBuf = '';
      await handleTask({ db, config: cfg, cwd: tmpDir, args: parseArgs(['task', 'list', '--all', '--json']), json: true });
      const allList = JSON.parse(stdoutBuf) as Array<{ title: string }>;
      assert.equal(allList.length, 2);
      assert.ok(allList.some((t) => t.title === 'Standalone verification'));
    } finally {
      process.stdout.write = origWrite;
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
