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

function parseClaudeJsonOutput(raw: string): { text: string; externalSessionId?: string; isError?: boolean } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    return { text: raw };
  }
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    return {
      text: typeof obj.result === 'string' ? obj.result : raw,
      externalSessionId: typeof obj.session_id === 'string' ? obj.session_id : undefined,
      isError: Boolean(obj.is_error),
    };
  } catch {
    return { text: raw };
  }
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly name = 'claude';
  private readonly activeProcesses = new Map<string, ChildProcess>();

  constructor(private readonly binaryPath: string = 'claude') {}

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
    const permissionMode = request.readOnly ? 'plan' : 'acceptEdits';
    const args = ['-p', request.prompt, '--output-format', 'json', '--permission-mode', permissionMode];
    if (request.model) {
      args.push('--model', request.model);
    }
    if (request.externalSessionId) {
      args.push('--resume', request.externalSessionId);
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
      onSpawn: request.onSpawn,
      env: request.env,
      activeProcesses: this.activeProcesses,
    });

    const parsed = parseClaudeJsonOutput(res.stdout);
    return {
      sessionId: request.sessionId,
      ...(parsed.externalSessionId ? { externalSessionId: parsed.externalSessionId } : {}),
      success: !res.cancelled && !res.timedOut && res.exitCode === 0 && !parsed.isError,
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
