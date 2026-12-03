import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { AdapterRegistry } from '../src/adapters/registry.js';
import { OpenCodeAdapter } from '../src/adapters/opencode-adapter.js';
import { ClaudeCodeAdapter } from '../src/adapters/claude-adapter.js';
import { AntigravityAdapter } from '../src/adapters/antigravity-adapter.js';
import { buildSandboxArgs } from '../src/adapters/process-runner.js';

describe('Milestone 2: Runtime Adapters & Session Persistence', () => {
  it('builds correct CLI arguments for OpenCode, Claude, and Antigravity', () => {
    const oc = new OpenCodeAdapter();
    assert.deepEqual(
      oc.buildArgs({ sessionId: 's1', prompt: 'fix bug', workingDirectory: '/tmp', model: 'anthropic/claude', externalSessionId: 'ext-1' }),
      ['run', '--format', 'json', '--archived', '--model', 'anthropic/claude', '--session', 'ext-1', 'fix bug']
    );

    const cl = new ClaudeCodeAdapter();
    assert.deepEqual(
      cl.buildArgs({ sessionId: 's2', prompt: 'fix bug', workingDirectory: '/tmp', model: 'sonnet', externalSessionId: 'ext-2' }),
      ['-p', 'fix bug', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--model', 'sonnet', '--resume', 'ext-2']
    );

    const agy = new AntigravityAdapter();
    const headlessPermissions = '{"permissions":{"allow":["command(*)","read_file(*)"]}}';
    assert.deepEqual(
      agy.buildArgs({ sessionId: 's3', prompt: 'fix bug', workingDirectory: '/tmp', model: 'gemini-pro', externalSessionId: 'conv-3' }),
      ['-p', 'fix bug', '--output-format', 'json', '--mode', 'accept-edits', '--settings', headlessPermissions, '--model', 'gemini-pro', '--conversation', 'conv-3']
    );
    assert.deepEqual(
      agy.buildArgs({ sessionId: 's4', prompt: 'fix bug', workingDirectory: '/tmp', isolatedWorkspace: true }),
      ['-p', 'fix bug', '--output-format', 'json', '--mode', 'accept-edits', '--settings', headlessPermissions]
    );
    assert.deepEqual(
      agy.buildArgs({ sessionId: 's5', prompt: 'fix bug', workingDirectory: '/tmp', isolatedWorkspace: true, allowSkipPermissions: true }),
      ['-p', 'fix bug', '--output-format', 'json', '--dangerously-skip-permissions']
    );
    const sbArgs = buildSandboxArgs('agy', ['-p', 'hi'], '/tmp/wt');
    assert.ok(sbArgs.includes('--ro-bind'));
    assert.ok(sbArgs.includes('--bind'));
    assert.ok(sbArgs.includes('/tmp/wt'));
  });

  it('parses JSON output and external session IDs using executable shim scripts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m2-shim-'));
    try {
      const ocShim = path.join(tmpDir, 'opencode-shim.sh');
      fs.writeFileSync(
        ocShim,
        `#!/bin/sh
echo '{"type":"step_start","sessionID":"ses_oc_123"}'
echo '{"type":"text","sessionID":"ses_oc_123","part":{"text":"OpenCode done"}}'
`,
        { mode: 0o755 }
      );

      const oc = new OpenCodeAdapter(ocShim);
      const sess = await oc.startSession(tmpDir);
      const res = await oc.executeTask({
        sessionId: sess.id,
        prompt: 'test',
        workingDirectory: tmpDir,
      });
      assert.equal(res.success, true);
      assert.equal(res.externalSessionId, 'ses_oc_123');
      assert.equal(res.output, 'OpenCode done');

      const clShim = path.join(tmpDir, 'claude-shim.sh');
      fs.writeFileSync(
        clShim,
        `#!/bin/sh
echo '{"result":"Claude done","session_id":"ses_cl_456","is_error":false}'
`,
        { mode: 0o755 }
      );
      const cl = new ClaudeCodeAdapter(clShim);
      const res2 = await cl.executeTask({
        sessionId: 's2',
        prompt: 'test',
        workingDirectory: tmpDir,
      });
      assert.equal(res2.success, true);
      assert.equal(res2.externalSessionId, 'ses_cl_456');
      assert.equal(res2.output, 'Claude done');

      const agyShim = path.join(tmpDir, 'agy-shim.sh');
      fs.writeFileSync(
        agyShim,
        `#!/bin/sh
echo 'jetski: permission warning'
echo '{"conversation_id":"conv_agy_789","status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}'
`,
        { mode: 0o755 }
      );
      const agy = new AntigravityAdapter(agyShim);
      const res3 = await agy.executeTask({
        sessionId: 's3',
        prompt: 'test',
        workingDirectory: tmpDir,
      });
      assert.equal(res3.success, false);
      assert.equal(res3.externalSessionId, 'conv_agy_789');
      assert.ok(res3.errorOutput.includes('denied tool action'));

      const slowShim = path.join(tmpDir, 'slow-shim.sh');
      fs.writeFileSync(slowShim, '#!/bin/sh\nsleep 2\n', { mode: 0o755 });
      const slowAgy = new AntigravityAdapter(slowShim);
      const resTimeout = await slowAgy.executeTask({
        sessionId: 's4',
        prompt: 'slow',
        workingDirectory: tmpDir,
        timeoutMs: 100,
      });
      assert.equal(resTimeout.success, false);
      assert.equal(resTimeout.cancelled, false);
      assert.ok(resTimeout.errorOutput.includes('timed out'));

      const quotaShim = path.join(tmpDir, 'quota-shim.sh');
      fs.writeFileSync(
        quotaShim,
        `#!/bin/sh
echo 'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429)","status":"RESOURCE_EXHAUSTED"}'
`,
        { mode: 0o755 }
      );
      const quotaAgy = new AntigravityAdapter(quotaShim);
      const resQuota = await quotaAgy.executeTask({
        sessionId: 's5',
        prompt: 'quota',
        workingDirectory: tmpDir,
      });
      assert.equal(resQuota.success, false);
      assert.equal(resQuota.quotaExceeded, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects installed runtimes via AdapterRegistry and persists sessions in SQLite', async () => {
    const registry = new AdapterRegistry();
    const caps = await registry.detectAll();
    const names = caps.map((c) => c.name);
    assert.deepEqual(names, ['opencode', 'claude', 'agy', 'mock']);
    const ocCap = caps.find((c) => c.name === 'opencode');
    assert.equal(typeof ocCap?.available, 'boolean');
    const mockCap = caps.find((c) => c.name === 'mock');
    assert.equal(mockCap?.available, true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m2-detect-'));
    try {
      const ocVersionShim = path.join(tmpDir, 'opencode-version.sh');
      fs.writeFileSync(ocVersionShim, '#!/bin/sh\necho "opencode 1.0.0"\n', { mode: 0o755 });
      const customRegistry = new AdapterRegistry(false);
      customRegistry.register(new OpenCodeAdapter(ocVersionShim));
      const customCaps = await customRegistry.detectAll();
      assert.equal(customCaps[0]?.available, true);
      assert.equal(customCaps[0]?.version, 'opencode 1.0.0');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const db = openDatabase(':memory:');
    try {
      runMigrations(db);
      const repos = createRepositories(db);
      const proj = repos.projects.create({ name: 'AFH', rootPath: process.cwd() });
      const task = repos.tasks.create({ projectId: proj.id, title: 'T', description: 'D', type: 'test' });
      const run = repos.runs.create(task.id, 'opencode');
      const session = repos.sessions.create(run.id, 'opencode');
      repos.sessions.update(session.id, 'completed', 'ses_oc_999');
      const rows = repos.sessions.listByRun(run.id);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.external_session_id, 'ses_oc_999');
    } finally {
      db.close();
    }
  });
});
