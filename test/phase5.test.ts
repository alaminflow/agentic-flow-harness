import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MockAgentAdapter } from '../src/adapters/mock-adapter.js';
import { OpenCodeAdapter } from '../src/adapters/opencode-adapter.js';

describe('Phase 5: Agent adapter and execution', () => {
  it('MockAgentAdapter detects runtime, starts session, and executes bounded task', async () => {
    const adapter = new MockAgentAdapter();
    const caps = await adapter.detectRuntime();
    assert.equal(caps.available, true);
    assert.equal(caps.name, 'mock');

    const session = await adapter.startSession('/tmp');
    assert.equal(session.runtimeName, 'mock');

    const result = await adapter.executeTask({
      sessionId: session.id,
      prompt: 'echo hello',
      workingDirectory: '/tmp',
    });
    assert.equal(result.success, true);
    assert.equal(result.cancelled, false);
    assert.ok(result.output.includes('echo hello'));
  });

  it('MockAgentAdapter supports cancellation via AbortSignal and cancelSession', async () => {
    const adapter = new MockAgentAdapter();
    const session = await adapter.startSession('/tmp');
    const controller = new AbortController();
    controller.abort();

    const res1 = await adapter.executeTask({
      sessionId: session.id,
      prompt: 'should cancel',
      workingDirectory: '/tmp',
      signal: controller.signal,
    });
    assert.equal(res1.success, false);
    assert.equal(res1.cancelled, true);

    const session2 = await adapter.startSession('/tmp');
    await adapter.cancelSession(session2.id);
    const res2 = await adapter.executeTask({
      sessionId: session2.id,
      prompt: 'also cancelled',
      workingDirectory: '/tmp',
    });
    assert.equal(res2.cancelled, true);
  });

  it('OpenCodeAdapter reports unavailable gracefully when binary is missing', async () => {
    const adapter = new OpenCodeAdapter('nonexistent-opencode-binary-xyz');
    const caps = await adapter.detectRuntime();
    assert.equal(caps.name, 'opencode');
    assert.equal(caps.available, false);
  });
});
