import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AntigravityAdapter } from '../src/adapters/antigravity-adapter.js';
import { ClaudeCodeAdapter } from '../src/adapters/claude-adapter.js';
import type { AgentAdapter, AgentExecutionRequest, AgentExecutionResult, AgentSession, RuntimeCapabilities } from '../src/adapters/types.js';
import { handleStatus } from '../src/cli/commands.js';
import { parseArgs } from '../src/cli/args.js';
import { loadConfig } from '../src/core/config.js';
import { Orchestrator } from '../src/core/orchestrator.js';
import { TaskEngine } from '../src/core/task-engine.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrator.js';
import { createRepositories } from '../src/db/repositories.js';

class UsageMockAdapter implements AgentAdapter {
  readonly name = 'mock';
  async detectRuntime(): Promise<RuntimeCapabilities> {
    return { name: 'mock', available: true, supportsStreaming: true, supportsCancellation: true };
  }
  async startSession(workingDirectory: string): Promise<AgentSession> {
    return { id: 'sess-usage', runtimeName: 'mock', workingDirectory, startedAt: new Date().toISOString() };
  }
  async executeTask(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    return {
      sessionId: req.sessionId,
      success: true,
      exitCode: 0,
      output: 'done',
      errorOutput: '',
      durationMs: 5,
      cancelled: false,
      usage: { inputTokens: 120, outputTokens: 45, cacheReadTokens: 30, totalTokens: 165, costUsd: 0.0125 },
    };
  }
  async cancelSession(): Promise<boolean> { return false; }
}

describe('T10: Token and cost tracking', () => {
  it('persists usage on run row and sums totals in afh status JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t10-'));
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
      const proj = repos.projects.create({ name: 'T10', rootPath: tmpDir });
      const engine = new TaskEngine(db);
      const t1 = engine.createTask({ projectId: proj.id, title: 'U1', description: 'D', type: 'feature' });
      const t2 = engine.createTask({ projectId: proj.id, title: 'U2', description: 'D', type: 'feature' });

      const verificationProfile = {
        name: 'node-check',
        checks: [{ name: 'ok', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      };
      const orchestrator = new Orchestrator(db);
      const r1 = await orchestrator.runTask({ taskId: t1.id, adapter: new UsageMockAdapter(), homeDir: tmpDir, verificationProfile });
      const r2 = await orchestrator.runTask({ taskId: t2.id, adapter: new UsageMockAdapter(), homeDir: tmpDir, verificationProfile });

      const row1 = repos.runs.findById(r1.runId);
      assert.equal(row1?.input_tokens, 120);
      assert.equal(row1?.output_tokens, 45);
      assert.equal(row1?.cache_read_tokens, 30);
      assert.equal(row1?.cost_usd, 0.0125);
      assert.ok(r2.runId);

      stdoutBuf = '';
      await handleStatus({
        db,
        config: loadConfig(process.env, tmpDir),
        cwd: tmpDir,
        args: parseArgs(['status', '--json']),
        json: true,
      });
      const metrics = JSON.parse(stdoutBuf) as Record<string, number>;
      assert.equal(metrics.totalInputTokens, 240);
      assert.equal(metrics.totalOutputTokens, 90);
      assert.equal(metrics.totalCacheReadTokens, 60);
      assert.ok(Math.abs((metrics.totalCostUsd ?? 0) - 0.025) < 1e-6);
    } finally {
      process.stdout.write = origWrite;
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses usage fields from agy and claude JSON outputs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t10-shims-'));
    try {
      const agyShim = path.join(tmpDir, 'agy.sh');
      fs.writeFileSync(
        agyShim,
        `#!/bin/sh
echo '{"conversation_id":"c1","status":"SUCCESS","response":"ok","usage":{"input_tokens":50,"output_tokens":20,"cache_read_tokens":10,"total_tokens":70}}'
`,
        { mode: 0o755 }
      );
      const agyRes = await new AntigravityAdapter(agyShim).executeTask({
        sessionId: 's1',
        prompt: 'hi',
        workingDirectory: tmpDir,
      });
      assert.deepEqual(agyRes.usage, { inputTokens: 50, outputTokens: 20, cacheReadTokens: 10, totalTokens: 70 });

      const claudeShim = path.join(tmpDir, 'claude.sh');
      fs.writeFileSync(
        claudeShim,
        `#!/bin/sh
echo '{"result":"ok","session_id":"s2","is_error":false,"total_cost_usd":0.05,"usage":{"input_tokens":100,"output_tokens":40,"cache_read_input_tokens":25}}'
`,
        { mode: 0o755 }
      );
      const clRes = await new ClaudeCodeAdapter(claudeShim).executeTask({
        sessionId: 's2',
        prompt: 'hi',
        workingDirectory: tmpDir,
      });
      assert.deepEqual(clRes.usage, { inputTokens: 100, outputTokens: 40, cacheReadTokens: 25, costUsd: 0.05 });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
