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
  canceledByStatus?: boolean;
  errorDetail?: string;
  structuredOutput?: unknown;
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

      const statusStr = typeof obj.status === 'string' ? obj.status : undefined;
      const canceledByStatus = statusStr === 'CANCELED' || statusStr === 'INTERRUPTED';
      const failedStatus = statusStr && statusStr !== 'SUCCESS' ? statusStr : undefined;
      const errorDetail =
        typeof obj.error === 'string'
          ? obj.error
          : obj.error && typeof obj.error === 'object'
            ? JSON.stringify(obj.error)
            : undefined;
      const structuredOutput = obj.structured_output !== undefined ? obj.structured_output : undefined;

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

      return {
        text,
        externalSessionId,
        deniedActions,
        failedStatus,
        ...(canceledByStatus ? { canceledByStatus: true } : {}),
        ...(errorDetail ? { errorDetail } : {}),
        ...(structuredOutput !== undefined ? { structuredOutput } : {}),
        ...(usage ? { usage } : {}),
      };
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
    // Headless print mode cannot prompt for tool confirmations. Without an
    // allow-rule, `agy` silently auto-denies the shell (command/Bash) and
    // out-of-workspace read_file tools, so coding tasks cannot build/test and
    // the read-only review gate cannot run `git diff` at all. The same allow
    // rule is therefore applied to review sessions too; edits stay blocked by
    // `--mode plan`, and the orchestrator fails closed if the worktree changes
    // during review.
    const headlessSettings = JSON.stringify({
      permissions: { allow: ['command(*)', 'read_file(*)'] },
    });
    if (request.readOnly) {
      args.push('--mode', 'plan', '--settings', headlessSettings);
    } else if (request.isolatedWorkspace && request.allowSkipPermissions) {
      args.push('--dangerously-skip-permissions');
    } else {
      args.push('--mode', 'accept-edits', '--settings', headlessSettings);
    }
    if (request.model) {
      args.push('--model', request.model);
    }
    if (request.externalSessionId) {
      args.push('--conversation', request.externalSessionId);
    }
    if (request.jsonSchema) {
      args.push('--json-schema', JSON.stringify(request.jsonSchema));
    }
    if (request.timeoutMs !== undefined) {
      args.push('--print-timeout', `${Math.max(1, Math.ceil(request.timeoutMs / 60_000))}m`);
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
      sandbox: request.sandbox,
      activeProcesses: this.activeProcesses,
    });

    const parsed = parseAgyJsonOutput(res.stdout);
    const hasDenied = Boolean(parsed.deniedActions && parsed.deniedActions.length > 0);
    const deniedMsg = hasDenied
      ? `Antigravity denied tool action(s): ${parsed.deniedActions!.join(', ')}`
      : '';

    const statusError =
      parsed.failedStatus && !parsed.errorDetail && !res.stderr.trim()
        ? `Antigravity exited with status ${parsed.failedStatus}`
        : parsed.errorDetail;
    const errorOutput = [res.stderr.trim(), deniedMsg, statusError].filter(Boolean).join('\n');
    const cancelled = res.cancelled || Boolean(parsed.canceledByStatus);
    const quotaExceeded =
      /RESOURCE_EXHAUSTED|quota reached|status"?:\s*"?RESOURCE_EXHAUSTED/i.test(
        `${res.stdout}\n${res.stderr}`
      );
    const success =
      !cancelled && !res.timedOut && !quotaExceeded && res.exitCode === 0 && !hasDenied && !parsed.failedStatus;

    return {
      sessionId: request.sessionId,
      ...(parsed.externalSessionId ? { externalSessionId: parsed.externalSessionId } : {}),
      success,
      output: parsed.text,
      errorOutput,
      exitCode: res.exitCode,
      cancelled,
      ...(quotaExceeded ? { quotaExceeded: true } : {}),
      durationMs: res.durationMs,
      ...(parsed.usage ? { usage: parsed.usage } : {}),
      ...(parsed.structuredOutput !== undefined ? { structuredOutput: parsed.structuredOutput } : {}),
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
