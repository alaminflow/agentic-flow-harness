import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';
import { AdapterRegistry } from '../src/adapters/registry.js';
import { OpenCodeAdapter, parseModelRef, type SdkServerHandle } from '../src/adapters/opencode-adapter.js';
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

  it('parseModelRef and shouldUseSdk handle model strings, custom binaries, and AFH_OPENCODE_MODE=cli', () => {
    assert.deepEqual(parseModelRef('anthropic/claude-sonnet-4'), {
      providerID: 'anthropic',
      id: 'claude-sonnet-4',
    });
    assert.deepEqual(parseModelRef('openrouter/org/model'), {
      providerID: 'openrouter',
      id: 'org/model',
    });
    assert.equal(parseModelRef(undefined), undefined);
    assert.equal(parseModelRef('noslash'), undefined);
    assert.equal(parseModelRef('/leading'), undefined);
    assert.equal(parseModelRef('trailing/'), undefined);

    const defaultOc = new OpenCodeAdapter();
    assert.equal(defaultOc.shouldUseSdk({ sessionId: 's1', prompt: 'hi', workingDirectory: '/tmp' }), true);
    assert.equal(
      defaultOc.shouldUseSdk({
        sessionId: 's1',
        prompt: 'hi',
        workingDirectory: '/tmp',
        env: { AFH_OPENCODE_MODE: 'cli' },
      }),
      false
    );

    const prevMode = process.env.AFH_OPENCODE_MODE;
    process.env.AFH_OPENCODE_MODE = 'cli';
    try {
      assert.equal(defaultOc.shouldUseSdk({ sessionId: 's1', prompt: 'hi', workingDirectory: '/tmp' }), false);
    } finally {
      if (prevMode === undefined) delete process.env.AFH_OPENCODE_MODE;
      else process.env.AFH_OPENCODE_MODE = prevMode;
    }

    const customOc = new OpenCodeAdapter('/usr/local/bin/opencode-custom');
    assert.equal(customOc.shouldUseSdk({ sessionId: 's1', prompt: 'hi', workingDirectory: '/tmp' }), false);
  });

  it('executeViaSdk handles prompt payload, wait+context streaming, readOnly resume, usage, and partial output on cancel/timeout', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    let contextCalls = 0;
    let waitMode: 'fast' | 'hang' | '404-idle' | '404-error' | '404-hang' = 'fast';
    let assistantError: unknown = undefined;

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let parsedBody: unknown;
        try {
          parsedBody = rawBody ? JSON.parse(rawBody) : undefined;
        } catch {
          parsedBody = rawBody;
        }
        calls.push({ method: req.method ?? '', url: req.url ?? '', body: parsedBody });

        res.setHeader('Content-Type', 'application/json');

        if (req.method === 'POST' && req.url === '/api/session') {
          res.end(JSON.stringify({ data: { id: 'ses_sdk_1' } }));
          return;
        }
        if (req.method === 'POST' && req.url?.endsWith('/agent')) {
          res.end(JSON.stringify({ data: { ok: true } }));
          return;
        }
        if (req.method === 'POST' && req.url?.endsWith('/model')) {
          res.end(JSON.stringify({ data: { ok: true } }));
          return;
        }
        if (req.method === 'POST' && req.url?.endsWith('/prompt')) {
          const body = parsedBody as { text?: string } | undefined;
          if (!body?.text) {
            res.statusCode = 400;
            res.end(JSON.stringify({ _tag: 'InvalidRequestError', message: 'Missing key at ["text"]' }));
            return;
          }
          res.end(JSON.stringify({ data: { id: 'inp_1', sessionID: 'ses_sdk_1' } }));
          return;
        }
        if (req.method === 'POST' && req.url?.endsWith('/wait')) {
          if (waitMode === '404-idle' || waitMode === '404-error' || waitMode === '404-hang') {
            res.statusCode = 404;
            res.end(JSON.stringify({ message: 'Not found' }));
            return;
          }
          if (waitMode === 'fast') {
            setTimeout(() => {
              res.statusCode = 204;
              res.end();
            }, 60);
          } else {
            // Hang until client aborts/closes or timeout triggers interrupt
            setTimeout(() => {
              if (!res.writableEnded) {
                res.statusCode = 204;
                res.end();
              }
            }, 2000);
          }
          return;
        }
        if (req.method === 'POST' && req.url?.endsWith('/interrupt')) {
          res.statusCode = 204;
          res.end();
          return;
        }
        if (req.method === 'GET' && req.url?.endsWith('/context')) {
          contextCalls++;
          const msgs =
            contextCalls === 1
              ? []
              : [
                  {
                    id: 'msg_1',
                    type: 'assistant',
                    content: [{ type: 'text', text: waitMode === 'hang' ? 'partial output' : 'Hello from SDK' }],
                    ...(assistantError ? { error: assistantError } : {}),
                  },
                  ...(waitMode === '404-idle'
                    ? [{ id: 'msg_idle', type: 'idle', outcome: 'succeeded' }]
                    : waitMode === '404-error'
                      ? [{ id: 'msg_err', type: 'error', error: { message: 'v2.4.2 session error' } }]
                      : []),
                ];
          res.end(JSON.stringify({ data: msgs }));
          return;
        }
        if (req.method === 'GET' && req.url?.startsWith('/api/session/')) {
          res.end(
            JSON.stringify({
              data: {
                id: 'ses_sdk_1',
                cost: 0.0125,
                tokens: { input: 100, output: 42, reasoning: 0, cache: { read: 10, write: 0 } },
              },
            })
          );
          return;
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'Not found' }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const handle: SdkServerHandle = {
      url: `http://127.0.0.1:${port}`,
      proc: { exitCode: null, killed: false } as unknown as SdkServerHandle['proc'],
      close: () => {},
    };

    try {
      const oc = new OpenCodeAdapter();
      const streamed: string[] = [];

      // 1. New session with readOnly + model
      const res1 = await oc.executeViaSdk(handle, {
        sessionId: 'afh-s1',
        prompt: 'build feature',
        workingDirectory: '/tmp/repo',
        model: 'anthropic/claude-sonnet-4',
        readOnly: true,
        onOutput: (chunk) => streamed.push(chunk),
      });
      assert.equal(res1.success, true);
      assert.equal(res1.externalSessionId, 'ses_sdk_1');
      assert.equal(res1.output, 'Hello from SDK');
      assert.equal(streamed.join(''), 'Hello from SDK');
      assert.deepEqual(res1.usage, {
        inputTokens: 100,
        outputTokens: 42,
        cacheReadTokens: 10,
        costUsd: 0.0125,
      });

      const createCall = calls.find((c) => c.method === 'POST' && c.url === '/api/session');
      assert.deepEqual(createCall?.body, {
        model: { providerID: 'anthropic', id: 'claude-sonnet-4' },
        agent: 'plan',
        location: { directory: '/tmp/repo' },
      });

      // 2. Resumed session with readOnly: true must call switchAgent('plan') and switchModel
      calls.length = 0;
      contextCalls = 0;
      const res2 = await oc.executeViaSdk(handle, {
        sessionId: 'afh-s2',
        externalSessionId: 'ses_sdk_1',
        prompt: 'review changes',
        workingDirectory: '/tmp/repo',
        model: 'openai/gpt-5',
        readOnly: true,
      });
      assert.equal(res2.success, true);
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url === '/api/session/ses_sdk_1/agent' &&
            (c.body as { agent?: string })?.agent === 'plan'
        )
      );
      assert.ok(
        calls.some(
          (c) =>
            c.method === 'POST' &&
            c.url === '/api/session/ses_sdk_1/model' &&
            (c.body as { model?: { providerID?: string } })?.model?.providerID === 'openai'
        )
      );

      // 3. Timeout preserves partial output and interrupts session
      calls.length = 0;
      contextCalls = 0;
      waitMode = 'hang';
      const resTimeout = await oc.executeViaSdk(handle, {
        sessionId: 'afh-s3',
        externalSessionId: 'ses_sdk_1',
        prompt: 'slow task',
        workingDirectory: '/tmp/repo',
        timeoutMs: 250,
      });
      assert.equal(resTimeout.success, false);
      assert.equal(resTimeout.cancelled, false);
      assert.equal(resTimeout.output, 'partial output');
      assert.ok(resTimeout.errorOutput.includes('Timed out'));
      assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/session/ses_sdk_1/interrupt'));

      // 4. Assistant error fails without CLI fallback
      calls.length = 0;
      contextCalls = 0;
      waitMode = 'fast';
      assistantError = { message: 'Provider rate limit' };
      const resErr = await oc.executeViaSdk(handle, {
        sessionId: 'afh-s4',
        externalSessionId: 'ses_sdk_1',
        prompt: 'failing task',
        workingDirectory: '/tmp/repo',
      });
      assert.equal(resErr.success, false);
      assert.ok(resErr.errorOutput.includes('Provider rate limit'));

      // 5. opencode v2.4.2 compatibility: wait() returns 404, falls back to context() idle/error without busy-looping
      calls.length = 0;
      contextCalls = 0;
      assistantError = undefined;
      waitMode = '404-idle';
      const res404Idle = await oc.executeViaSdk(handle, {
        sessionId: 'afh-s5',
        externalSessionId: 'ses_sdk_1',
        prompt: 'v2.4.2 idle',
        workingDirectory: '/tmp/repo',
      });
      assert.equal(res404Idle.success, true);
      assert.equal(res404Idle.output, 'Hello from SDK');
      assert.ok(contextCalls <= 10, `expected bounded context polls, got ${contextCalls}`);

      // Verify 404 /wait does not busy-loop over a 420ms wait window
      calls.length = 0;
      contextCalls = 0;
      waitMode = '404-hang';
      const res404Hang = await oc.executeViaSdk(handle, {
        sessionId: 'afh-s5b',
        externalSessionId: 'ses_sdk_1',
        prompt: 'v2.4.2 bounded poll',
        workingDirectory: '/tmp/repo',
        timeoutMs: 420,
      });
      assert.equal(res404Hang.success, false);
      assert.ok(contextCalls <= 10, `expected <= 10 context polls in 420ms, got ${contextCalls}`);

      calls.length = 0;
      contextCalls = 0;
      waitMode = '404-error';
      const res404Err = await oc.executeViaSdk(handle, {
        sessionId: 'afh-s6',
        externalSessionId: 'ses_sdk_1',
        prompt: 'v2.4.2 error',
        workingDirectory: '/tmp/repo',
      });
      assert.equal(res404Err.success, false);
      assert.ok(res404Err.errorOutput.includes('v2.4.2 session error'));
    } finally {
      server.close();
    }
  });

  it('starts passwordless opencode serve, isolates env changes, disposes cleanly, and only falls back to CLI on server startup failure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-m2-sdk-proc-'));
    try {
      const cliMarker = path.join(tmpDir, 'cli-ran.txt');
      const ocBin = path.join(tmpDir, 'opencode');
      fs.writeFileSync(
        ocBin,
        `#!/usr/bin/env node
const http = require('node:http');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'serve') {
  if (process.env.MOCK_SERVE_FAIL === '1') {
    console.error('serve disabled');
    process.exit(1);
  }
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/api/session') {
      if (process.env.MOCK_PROMPT_FAIL === '1') {
        res.statusCode = 500;
        res.end(JSON.stringify({ message: 'internal error' }));
        return;
      }
      res.end(JSON.stringify({ data: { id: 'ses_srv_1' } }));
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/prompt')) {
      srv._prompted = true;
      res.end(JSON.stringify({ data: { id: 'inp_1' } }));
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/wait')) {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url.endsWith('/context')) {
      const msgs = srv._prompted
        ? [{ id: 'm1', type: 'assistant', content: [{ type: 'text', text: 'ok:' + (process.env.MOCK_TAG || '') }] }]
        : [];
      res.end(JSON.stringify({ data: msgs }));
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/api/session/')) {
      res.end(JSON.stringify({ data: { id: 'ses_srv_1', cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  srv.listen(0, '127.0.0.1', () => {
    const port = srv.address().port;
    console.log('opencode server listening on http://127.0.0.1:' + port);
  });
  process.on('SIGTERM', () => srv.close(() => process.exit(0)));
} else {
  fs.writeFileSync(${JSON.stringify(cliMarker)}, 'cli');
  console.log(JSON.stringify({ type: 'text', sessionID: 'ses_cli_fallback', part: { text: 'CLI fallback ok' } }));
}
`,
        { mode: 0o755 }
      );

      const oc = new OpenCodeAdapter();
      const baseEnv = { ...process.env, PATH: `${tmpDir}:${process.env.PATH ?? ''}` };

      try {
        // Passwordless serve succeeds
        const r1 = await oc.executeTask({
          sessionId: 'srv-1',
          prompt: 'hello',
          workingDirectory: tmpDir,
          env: { ...baseEnv, MOCK_TAG: 'A' },
        });
        assert.equal(r1.success, true);
        assert.equal(r1.output, 'ok:A');
        assert.equal(fs.existsSync(cliMarker), false);

        // Changed env restarts server with new env
        const r2 = await oc.executeTask({
          sessionId: 'srv-2',
          prompt: 'hello',
          workingDirectory: tmpDir,
          env: { ...baseEnv, MOCK_TAG: 'B' },
        });
        assert.equal(r2.success, true);
        assert.equal(r2.output, 'ok:B');

        // Post-startup SDK error must NOT fall back to CLI
        await assert.rejects(
          () =>
            oc.executeTask({
              sessionId: 'srv-3',
              prompt: 'hello',
              workingDirectory: tmpDir,
              env: { ...baseEnv, MOCK_PROMPT_FAIL: '1' },
            }),
          /Failed to create OpenCode SDK session/
        );
        assert.equal(fs.existsSync(cliMarker), false);

        // Strict SDK mode (AFH_OPENCODE_MODE=sdk) must fail closed and NEVER fall back to CLI
        const rStrictFail = await oc.executeTask({
          sessionId: 'srv-strict-fail',
          prompt: 'hello',
          workingDirectory: tmpDir,
          env: { ...baseEnv, MOCK_SERVE_FAIL: '1', AFH_OPENCODE_MODE: 'sdk' },
        });
        assert.equal(rStrictFail.success, false);
        assert.equal(rStrictFail.exitCode, 1);
        assert.ok(rStrictFail.errorOutput.includes('AFH_OPENCODE_MODE=sdk'));
        assert.equal(fs.existsSync(cliMarker), false);

        // Server startup failure DOES fall back to CLI when not in strict SDK mode
        const rFallback = await oc.executeTask({
          sessionId: 'srv-4',
          prompt: 'hello',
          workingDirectory: tmpDir,
          env: { ...baseEnv, MOCK_SERVE_FAIL: '1' },
        });
        assert.equal(rFallback.success, true);
        assert.equal(rFallback.output, 'CLI fallback ok');
        assert.equal(fs.existsSync(cliMarker), true);
      } finally {
        oc.dispose();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
