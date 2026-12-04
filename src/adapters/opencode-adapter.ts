import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createOpencodeClient, type OpencodeClient } from '@opencode-ai/sdk/v2';
import { probeCliVersion, spawnCliProcess } from './process-runner.js';
import type {
  AgentAdapter,
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentSession,
  AgentUsage,
  RuntimeCapabilities,
} from './types.js';

export interface SdkServerHandle {
  url: string;
  authHeader?: string;
  proc: ChildProcess;
  close: () => void;
}

interface V2ContextMessage {
  id?: string;
  type?: string;
  text?: string;
  outcome?: string;
  error?: unknown;
  content?: Array<{ type?: string; text?: string }>;
  cost?: number;
  tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { read?: number; write?: number };
  };
}

function formatSdkError(err: unknown): string {
  if (!err) return 'Unknown error';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function unwrapData<T>(res: { data?: unknown }): T | undefined {
  const raw = res.data as { data?: T } | T | undefined;
  if (raw && typeof raw === 'object' && 'data' in raw) {
    return (raw as { data?: T }).data;
  }
  return raw as T | undefined;
}

export function parseModelRef(model?: string): { providerID: string; id: string } | undefined {
  if (!model) return undefined;
  const slashIdx = model.indexOf('/');
  if (slashIdx <= 0 || slashIdx === model.length - 1) return undefined;
  return {
    providerID: model.slice(0, slashIdx),
    id: model.slice(slashIdx + 1),
  };
}

function computeEnvKey(env?: NodeJS.ProcessEnv): string {
  if (!env) return '';
  return JSON.stringify(
    Object.entries(env)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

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
  private readonly activeSdkSessions = new Map<
    string,
    { server: SdkServerHandle; externalSessionId: string; cancel: () => void }
  >();
  private serverPromise: Promise<SdkServerHandle> | undefined;
  private serverHandle: SdkServerHandle | undefined;
  private serverEnvKey = '';
  private exitHookRegistered = false;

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
    // CLI fallback flags; SDK mode enforces readOnly via `agent: 'plan'`.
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

  shouldUseSdk(request: AgentExecutionRequest): boolean {
    if (this.binaryPath !== 'opencode') return false;
    if (request.env?.AFH_OPENCODE_MODE === 'cli' || process.env.AFH_OPENCODE_MODE === 'cli') {
      return false;
    }
    return true;
  }

  private async getOrStartServer(env?: NodeJS.ProcessEnv): Promise<SdkServerHandle> {
    const envKey = computeEnvKey(env);
    if (
      this.serverHandle &&
      this.serverHandle.proc.exitCode === null &&
      !this.serverHandle.proc.killed &&
      this.serverEnvKey === envKey
    ) {
      return this.serverHandle;
    }

    if (this.serverPromise && this.serverEnvKey === envKey) {
      return this.serverPromise;
    }

    // If env changed while a previous server is running or starting, tear it down first.
    if (this.serverPromise) {
      try {
        await this.serverPromise;
      } catch {
        // Ignore startup error of superseded server
      }
    }
    if (this.serverHandle) {
      this.dispose();
    }

    this.serverEnvKey = envKey;
    this.serverPromise = this.startSdkServer(env)
      .then((handle) => {
        this.serverHandle = handle;
        this.serverPromise = undefined;
        return handle;
      })
      .catch((err) => {
        this.serverPromise = undefined;
        throw err;
      });

    return this.serverPromise;
  }

  private startSdkServer(env?: NodeJS.ProcessEnv): Promise<SdkServerHandle> {
    return new Promise((resolve, reject) => {
      const mergedEnv = env ? { ...process.env, ...env } : process.env;
      const proc = spawn(this.binaryPath, ['serve', '--hostname=127.0.0.1', '--port=0'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: mergedEnv,
      });

      const close = () => {
        if (proc.exitCode === null && !proc.killed) {
          proc.kill('SIGTERM');
        }
        if (this.serverHandle?.proc === proc) {
          this.serverHandle = undefined;
        }
      };

      if (!this.exitHookRegistered) {
        this.exitHookRegistered = true;
        const onShutdown = () => {
          this.dispose();
        };
        process.once('beforeExit', onShutdown);
        process.once('exit', onShutdown);
      }

      let settled = false;
      let output = '';
      let passwordGraceTimer: ReturnType<typeof setTimeout> | undefined;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (passwordGraceTimer) clearTimeout(passwordGraceTimer);
        close();
        reject(new Error('Timed out waiting for opencode serve to start'));
      }, 10_000);
      timer.unref();

      let url = '';
      let password = mergedEnv.OPENCODE_SERVER_PASSWORD ?? '';

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (passwordGraceTimer) clearTimeout(passwordGraceTimer);
        proc.stdout?.off('data', onData);
        proc.stderr?.off('data', onData);
        (proc.stdout as { unref?: () => void } | null)?.unref?.();
        (proc.stderr as { unref?: () => void } | null)?.unref?.();
        proc.unref();
        const authHeader = password
          ? `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`
          : undefined;
        resolve({ url, authHeader, proc, close });
      };

      const onData = (chunk: Buffer) => {
        if (settled) return;
        output += chunk.toString('utf8');
        const urlMatch = output.match(/server listening on\s+(https?:\/\/[^\s]+)/);
        const pwdMatch = output.match(/server password\s+([^\s]+)/);
        if (urlMatch?.[1]) url = urlMatch[1];
        if (pwdMatch?.[1]) password = pwdMatch[1];
        if (url && password) {
          finish();
        } else if (url && !passwordGraceTimer) {
          // Password line may follow in the next chunk or be omitted entirely (passwordless mode).
          passwordGraceTimer = setTimeout(finish, 50);
          passwordGraceTimer.unref();
        }
      };

      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (passwordGraceTimer) clearTimeout(passwordGraceTimer);
        reject(err);
      });
      proc.on('exit', (code) => {
        if (this.serverHandle?.proc === proc) {
          this.serverHandle = undefined;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (passwordGraceTimer) clearTimeout(passwordGraceTimer);
          reject(new Error(`opencode serve exited with code ${code}: ${output.trim()}`));
        }
      });
    });
  }

  dispose(): void {
    this.serverHandle?.close();
    this.serverHandle = undefined;
    this.serverPromise = undefined;
    this.serverEnvKey = '';
  }

  async executeViaSdk(
    server: SdkServerHandle,
    request: AgentExecutionRequest,
    startTime: number = Date.now()
  ): Promise<AgentExecutionResult> {
    const client: OpencodeClient = createOpencodeClient({
      baseUrl: server.url,
      ...(server.authHeader ? { headers: { Authorization: server.authHeader } } : {}),
    });

    let externalSessionId = request.externalSessionId;
    const modelRef = parseModelRef(request.model);

    if (!externalSessionId) {
      const created = await client.v2.session.create({
        ...(modelRef ? { model: modelRef } : {}),
        ...(request.readOnly ? { agent: 'plan' } : {}),
        location: { directory: request.workingDirectory },
      });
      const sessionData = unwrapData<{ id?: string }>(created);
      if (!sessionData?.id) {
        throw new Error(
          `Failed to create OpenCode SDK session (status ${created.response?.status ?? 'unknown'})`
        );
      }
      externalSessionId = sessionData.id;
    } else {
      if (request.readOnly) {
        const switched = await client.v2.session.switchAgent({
          sessionID: externalSessionId,
          agent: 'plan',
        });
        if (switched.error) {
          throw new Error(`Failed to switch OpenCode SDK agent to plan: ${formatSdkError(switched.error)}`);
        }
      }
      if (modelRef) {
        const switched = await client.v2.session.switchModel({
          sessionID: externalSessionId,
          model: modelRef,
        });
        if (switched.error) {
          throw new Error(`Failed to switch OpenCode SDK model: ${formatSdkError(switched.error)}`);
        }
      }
    }

    let cancelled = false;
    let timedOut = false;
    let settleWait: (() => void) | undefined;
    const abortWaitPromise = new Promise<void>((resolve) => {
      settleWait = resolve;
    });
    const timeoutMs = request.timeoutMs ?? 300_000;

    const interruptSession = async () => {
      try {
        await client.v2.session.interrupt({ sessionID: externalSessionId! });
      } catch {
        // Ignore interrupt errors during teardown
      }
    };

    const triggerCancel = () => {
      cancelled = true;
      settleWait?.();
      void interruptSession();
    };

    this.activeSdkSessions.set(request.sessionId, {
      server,
      externalSessionId,
      cancel: triggerCancel,
    });

    const onAbort = () => {
      triggerCancel();
    };
    if (request.signal) {
      if (request.signal.aborted) {
        onAbort();
      } else {
        request.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      settleWait?.();
      void interruptSession();
    }, timeoutMs);
    timeoutTimer.unref();

    try {
      const beforeCtx = await client.v2.session.context({ sessionID: externalSessionId });
      const beforeMsgs = unwrapData<V2ContextMessage[]>(beforeCtx) ?? [];
      const baselineCount = beforeMsgs.length;

      const promptRes = await fetch(`${server.url}/api/session/${externalSessionId}/prompt`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(server.authHeader ? { Authorization: server.authHeader } : {}),
        },
        body: JSON.stringify({ text: request.prompt }),
      });

      if (!promptRes.ok) {
        const errBody = await promptRes.text();
        return {
          sessionId: request.sessionId,
          externalSessionId,
          success: false,
          output: '',
          errorOutput: `OpenCode SDK prompt failed (${promptRes.status}): ${errBody}`,
          exitCode: 1,
          cancelled,
          durationMs: Date.now() - startTime,
        };
      }

      let emittedChars = 0;
      let latestMsgs: V2ContextMessage[] = [];
      let terminalSeen = false;
      let terminalOutcome: string | undefined;
      let terminalError: unknown;

      const extractAssistantText = (msgs: V2ContextMessage[]): string =>
        msgs
          .filter((m) => m.type === 'assistant')
          .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
          .filter((c) => c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text!)
          .join('\n');

      const pollContext = async () => {
        try {
          const ctxRes = await client.v2.session.context(
            { sessionID: externalSessionId },
            { signal: AbortSignal.timeout(5_000) }
          );
          if (ctxRes.error) return;
          const msgs = unwrapData<V2ContextMessage[]>(ctxRes) ?? [];
          const newMsgs = msgs.slice(baselineCount);
          latestMsgs = newMsgs;

          const assistantText = extractAssistantText(newMsgs);
          if (assistantText.length > emittedChars) {
            request.onOutput?.(assistantText.slice(emittedChars));
            emittedChars = assistantText.length;
          }

          const terminal = newMsgs.find((m) => m.type === 'idle' || m.type === 'error');
          if (terminal) {
            terminalSeen = true;
            terminalOutcome = terminal.type === 'error' ? 'failed' : terminal.outcome;
            if (terminal.type === 'error') {
              terminalError = terminal.error ?? 'OpenCode session error';
            }
            settleWait?.();
          }
        } catch {
          // Preserve previously collected messages on transient/teardown errors
        }
      };

      let waitSettled = false;
      let waitError: unknown;
      const waitPromise = Promise.race([
        client.v2.session.wait({ sessionID: externalSessionId }).then(
          (res) => {
            // opencode v2.4.2 does not implement POST /api/session/:id/wait (returns 404);
            // fall back to context() polling for idle/error messages in that case.
            if (res.response?.status === 404) {
              return abortWaitPromise;
            }
            waitSettled = true;
            if (res.error) waitError = res.error;
          },
          (err) => {
            waitSettled = true;
            waitError = err;
          }
        ),
        abortWaitPromise,
      ]);

      while (!waitSettled && !terminalSeen && !cancelled && !timedOut) {
        await Promise.race([new Promise((r) => setTimeout(r, 200)), waitPromise]);
        if (!cancelled && !timedOut) {
          await pollContext();
        }
      }

      if (!terminalSeen && !cancelled && !timedOut) {
        await pollContext();
      }
      const output = extractAssistantText(latestMsgs);

      let infoData: V2ContextMessage | undefined;
      try {
        const infoRes = await client.v2.session.get(
          { sessionID: externalSessionId },
          { signal: AbortSignal.timeout(5_000) }
        );
        if (!infoRes.error) {
          infoData = unwrapData<V2ContextMessage>(infoRes);
        }
      } catch {
        // Ignore get errors during teardown
      }

      const lastAssistant = [...latestMsgs].reverse().find((m) => m.type === 'assistant');
      const t = infoData?.tokens ?? lastAssistant?.tokens;
      const cost = typeof infoData?.cost === 'number' ? infoData.cost : lastAssistant?.cost;
      let usage: AgentUsage | undefined;
      if (t || typeof cost === 'number') {
        usage = {
          ...(typeof t?.input === 'number' ? { inputTokens: t.input } : {}),
          ...(typeof t?.output === 'number' ? { outputTokens: t.output } : {}),
          ...(typeof t?.cache?.read === 'number' ? { cacheReadTokens: t.cache.read } : {}),
          ...(typeof cost === 'number' ? { costUsd: cost } : {}),
        };
      }

      const assistantErrorMsg = latestMsgs.find((m) => m.type === 'assistant' && m.error);
      const success =
        !cancelled &&
        !timedOut &&
        !waitError &&
        !assistantErrorMsg &&
        terminalOutcome !== 'failed' &&
        terminalOutcome !== 'error';
      const errorOutput = timedOut
        ? `Timed out after ${timeoutMs}ms`
        : waitError
          ? formatSdkError(waitError)
          : terminalError
            ? formatSdkError(terminalError)
            : assistantErrorMsg?.error
              ? formatSdkError(assistantErrorMsg.error)
              : '';

      return {
        sessionId: request.sessionId,
        externalSessionId,
        success,
        output,
        errorOutput,
        exitCode: success ? 0 : 1,
        cancelled,
        durationMs: Date.now() - startTime,
        ...(usage ? { usage } : {}),
      };
    } finally {
      clearTimeout(timeoutTimer);
      request.signal?.removeEventListener('abort', onAbort);
      this.activeSdkSessions.delete(request.sessionId);
    }
  }

  async executeTask(request: AgentExecutionRequest): Promise<AgentExecutionResult> {
    if (this.shouldUseSdk(request)) {
      const startTime = Date.now();
      const strictSdk =
        request.env?.AFH_OPENCODE_MODE === 'sdk' || process.env.AFH_OPENCODE_MODE === 'sdk';
      let server: SdkServerHandle | undefined;
      try {
        server = await this.getOrStartServer(request.env);
      } catch (err) {
        if (strictSdk) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            sessionId: request.sessionId,
            success: false,
            output: '',
            errorOutput: `OpenCode SDK server failed to start (AFH_OPENCODE_MODE=sdk): ${msg}`,
            exitCode: 1,
            cancelled: false,
            durationMs: Date.now() - startTime,
          };
        }
        // Fall back to CLI mode only when `opencode serve` is unavailable (e.g. CLI shim in tests)
      }
      if (server) {
        return await this.executeViaSdk(server, request, startTime);
      }
    }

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
    const sdkEntry = this.activeSdkSessions.get(sessionId);
    if (sdkEntry) {
      sdkEntry.cancel();
      this.activeSdkSessions.delete(sessionId);
      return true;
    }

    const child = this.activeProcesses.get(sessionId);
    if (!child) return false;
    child.kill('SIGTERM');
    this.activeProcesses.delete(sessionId);
    return true;
  }
}
