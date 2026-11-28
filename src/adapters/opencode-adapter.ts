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

function parseOpenCodeJsonOutput(raw: string): { text: string; externalSessionId?: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const textParts: string[] = [];
  let externalSessionId: string | undefined;
  let parsedAny = false;

  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const evt = JSON.parse(line) as Record<string, unknown>;
      parsedAny = true;
      if (typeof evt.sessionID === 'string' && !externalSessionId) {
        externalSessionId = evt.sessionID;
      } else if (typeof evt.sessionId === 'string' && !externalSessionId) {
        externalSessionId = evt.sessionId;
      }
      if (evt.type === 'text' && evt.part && typeof evt.part === 'object') {
        const partText = (evt.part as Record<string, unknown>).text;
        if (typeof partText === 'string') textParts.push(partText);
      } else if (typeof evt.content === 'string') {
        textParts.push(evt.content);
      }
    } catch {
      // Non-JSON line; ignore
    }
  }

  return {
    text: parsedAny && textParts.length > 0 ? textParts.join('\n') : raw,
    externalSessionId,
  };
}

export class OpenCodeAdapter implements AgentAdapter {
  readonly name = 'opencode';
  private readonly activeProcesses = new Map<string, ChildProcess>();

  constructor(private readonly binaryPath: string = 'opencode') {}

  async detectRuntime(): Promise<RuntimeCapabilities> {
    const probe = await probeCliVersion(this.binaryPath);
    return {
      name: this.name,
      available: probe.available,
      ...(probe.version ? { version: probe.version } : {}),
      supportsStreaming: true,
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
    // Note: opencode `run` CLI has no read-only permission flag; request.readOnly is not enforced by CLI flags.
    const args = ['run', '--format', 'json', '--archived'];
    if (request.model) {
      args.push('--model', request.model);
    }
    if (request.externalSessionId) {
      args.push('--session', request.externalSessionId);
    }
    args.push(request.prompt);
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

    const parsed = parseOpenCodeJsonOutput(res.stdout);
    return {
      sessionId: request.sessionId,
      ...(parsed.externalSessionId ? { externalSessionId: parsed.externalSessionId } : {}),
      success: !res.cancelled && !res.timedOut && res.exitCode === 0,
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
