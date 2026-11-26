import crypto from 'node:crypto';
import type {
  AgentAdapter,
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentSession,
  RuntimeCapabilities,
} from './types.js';

export type MockHandler = (
  request: AgentExecutionRequest
) => Promise<{ output: string; errorOutput?: string; exitCode?: number }>;

export class MockAgentAdapter implements AgentAdapter {
  readonly name = 'mock';
  private readonly cancelledSessions = new Set<string>();

  constructor(private readonly handler?: MockHandler) {}

  async detectRuntime(): Promise<RuntimeCapabilities> {
    return {
      name: this.name,
      available: true,
      version: '1.0.0-mock',
      supportsStreaming: false,
      supportsCancellation: true,
    };
  }

  async startSession(workingDirectory: string): Promise<AgentSession> {
    return {
      id: crypto.randomUUID(),
      runtimeName: this.name,
      workingDirectory,
      startedAt: new Date().toISOString(),
    };
  }

  async executeTask(request: AgentExecutionRequest): Promise<AgentExecutionResult> {
    const start = Date.now();

    if (request.signal?.aborted || this.cancelledSessions.has(request.sessionId)) {
      return {
        sessionId: request.sessionId,
        success: false,
        output: '',
        errorOutput: 'Session cancelled',
        exitCode: null,
        cancelled: true,
        durationMs: Date.now() - start,
      };
    }

    if (this.handler) {
      const res = await this.handler(request);
      const exitCode = res.exitCode ?? 0;
      return {
        sessionId: request.sessionId,
        success: exitCode === 0,
        output: res.output,
        errorOutput: res.errorOutput ?? '',
        exitCode,
        cancelled: false,
        durationMs: Date.now() - start,
      };
    }

    return {
      sessionId: request.sessionId,
      success: true,
      output: `Mock executed: ${request.prompt}`,
      errorOutput: '',
      exitCode: 0,
      cancelled: false,
      durationMs: Date.now() - start,
    };
  }

  async cancelSession(sessionId: string): Promise<boolean> {
    this.cancelledSessions.add(sessionId);
    return true;
  }
}
