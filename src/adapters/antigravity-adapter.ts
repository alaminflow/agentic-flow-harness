import crypto from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { probeCliVersion, spawnCliProcess } from './process-runner.js';
import type {
  AgentAdapter,
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentSession,
  RuntimeCapabilities,
} from './types.js';

function parseAgyJsonOutput(raw: string): { text: string; externalSessionId?: string } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    return { text: raw };
  }
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const text =
      typeof obj.response === 'string'
        ? obj.response
        : typeof obj.result === 'string'
          ? obj.result
          : raw;
    const externalSessionId =
      typeof obj.conversationId === 'string'
        ? obj.conversationId
        : typeof obj.sessionId === 'string'
          ? obj.sessionId
          : undefined;
    return { text, externalSessionId };
  } catch {
    return { text: raw };
  }
}

export class AntigravityAdapter implements AgentAdapter {
  readonly name = 'agy';
  private readonly activeProcesses = new Map<string, ChildProcess>();

  constructor(private readonly binaryPath: string = 'agy') {}

  async detectRuntime(): Promise<RuntimeCapabilities> {
    const probe = await probeCliVersion(this.binaryPath);
    return {
      name: this.name,
      available: probe.available,
      ...(probe.version ? { version: probe.version } : {}),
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

  buildArgs(request: AgentExecutionRequest): string[] {
    const args = ['-p', request.prompt, '--output-format', 'json', '--mode', 'accept-edits'];
    if (request.model) {
      args.push('--model', request.model);
    }
    if (request.externalSessionId) {
      args.push('--conversation', request.externalSessionId);
    }
    return args;
  }

  async executeTask(request: AgentExecutionRequest): Promise<AgentExecutionResult> {
    const res = await spawnCliProcess({
      binaryPath: this.binaryPath,
      args: this.buildArgs(request),
      cwd: request.workingDirectory,
      sessionId: request.sessionId,
      timeoutMs: request.timeoutMs ?? 300_000,
      signal: request.signal,
      onOutput: request.onOutput,
      activeProcesses: this.activeProcesses,
    });

    const parsed = parseAgyJsonOutput(res.stdout);
    return {
      sessionId: request.sessionId,
      ...(parsed.externalSessionId ? { externalSessionId: parsed.externalSessionId } : {}),
      success: !res.cancelled && res.exitCode === 0,
      output: parsed.text,
      errorOutput: res.stderr,
      exitCode: res.exitCode,
      cancelled: res.cancelled,
      durationMs: res.durationMs,
    };
  }

  async cancelSession(sessionId: string): Promise<boolean> {
    const child = this.activeProcesses.get(sessionId);
    if (!child) return false;
    child.kill('SIGTERM');
    this.activeProcesses.delete(sessionId);
    return true;
  }
}
