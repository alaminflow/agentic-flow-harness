import crypto from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { probeCliVersion, spawnCliProcess } from './process-runner.js';
import type {
  AgentAdapter,
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentSession,
  AgentUsage,
  RuntimeCapabilities,
} from './types.js';

interface ParsedAgyOutput {
  text: string;
  externalSessionId?: string;
  deniedActions?: string[];
  failedStatus?: string;
  usage?: AgentUsage;
}

function parseAgyJsonOutput(raw: string): ParsedAgyOutput {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.startsWith('{')) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const text =
        typeof obj.response === 'string'
          ? obj.response
          : typeof obj.result === 'string'
            ? obj.result
            : raw;
      const externalSessionId =
        typeof obj.conversation_id === 'string'
          ? obj.conversation_id
          : typeof obj.conversationId === 'string'
            ? obj.conversationId
            : typeof obj.session_id === 'string'
              ? obj.session_id
              : typeof obj.sessionId === 'string'
                ? obj.sessionId
                : undefined;

      const deniedActions = Array.isArray(obj.denied_actions)
        ? obj.denied_actions.map((a) =>
            typeof a === 'object' && a !== null
              ? `${(a as Record<string, unknown>).action ?? 'tool'}(${(a as Record<string, unknown>).display_name ?? ''})`
              : String(a)
          )
        : undefined;

      const failedStatus =
        typeof obj.status === 'string' && obj.status !== 'SUCCESS' ? obj.status : undefined;

      let usage: AgentUsage | undefined;
      if (obj.usage && typeof obj.usage === 'object') {
        const u = obj.usage as Record<string, unknown>;
        const inputTokens = typeof u.input_tokens === 'number' ? u.input_tokens : undefined;
        const outputTokens = typeof u.output_tokens === 'number' ? u.output_tokens : undefined;
        const cacheReadTokens = typeof u.cache_read_tokens === 'number' ? u.cache_read_tokens : undefined;
        const totalTokens = typeof u.total_tokens === 'number' ? u.total_tokens : undefined;
        const costUsd = typeof u.cost_usd === 'number' ? u.cost_usd : undefined;
        if (
          inputTokens !== undefined ||
          outputTokens !== undefined ||
          cacheReadTokens !== undefined ||
          totalTokens !== undefined ||
          costUsd !== undefined
        ) {
          usage = {
            ...(inputTokens !== undefined ? { inputTokens } : {}),
            ...(outputTokens !== undefined ? { outputTokens } : {}),
            ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
            ...(totalTokens !== undefined ? { totalTokens } : {}),
            ...(costUsd !== undefined ? { costUsd } : {}),
          };
        }
      }

      return { text, externalSessionId, deniedActions, failedStatus, ...(usage ? { usage } : {}) };
    } catch {
      // Try earlier line
    }
  }

  return { text: raw };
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
    const args = ['-p', request.prompt, '--output-format', 'json'];
    if (request.readOnly) {
      args.push('--mode', 'default');
    } else if (request.isolatedWorkspace) {
      args.push('--dangerously-skip-permissions');
    } else {
      args.push('--mode', 'accept-edits');
    }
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
      onSpawn: request.onSpawn,
      env: request.env,
      activeProcesses: this.activeProcesses,
    });

    const parsed = parseAgyJsonOutput(res.stdout);
    const hasDenied = Boolean(parsed.deniedActions && parsed.deniedActions.length > 0);
    const deniedMsg = hasDenied
      ? `Antigravity denied tool action(s): ${parsed.deniedActions!.join(', ')}`
      : '';

    const errorOutput = [res.stderr.trim(), deniedMsg].filter(Boolean).join('\n');
    const quotaExceeded =
      /RESOURCE_EXHAUSTED|quota reached|status"?:\s*"?RESOURCE_EXHAUSTED/i.test(
        `${res.stdout}\n${res.stderr}`
      );
    const success =
      !res.cancelled && !res.timedOut && !quotaExceeded && res.exitCode === 0 && !hasDenied && !parsed.failedStatus;

    return {
      sessionId: request.sessionId,
      ...(parsed.externalSessionId ? { externalSessionId: parsed.externalSessionId } : {}),
      success,
      output: parsed.text,
      errorOutput,
      exitCode: res.exitCode,
      cancelled: res.cancelled,
      ...(quotaExceeded ? { quotaExceeded: true } : {}),
      durationMs: res.durationMs,
      ...(parsed.usage ? { usage: parsed.usage } : {}),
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
