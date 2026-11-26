import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  AgentAdapter,
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentSession,
  RuntimeCapabilities,
} from './types.js';

const execFileAsync = promisify(execFile);

export class OpenCodeAdapter implements AgentAdapter {
  readonly name = 'opencode';
  private readonly activeProcesses = new Map<string, ChildProcess>();

  constructor(private readonly binaryPath: string = 'opencode') {}

  async detectRuntime(): Promise<RuntimeCapabilities> {
    try {
      const { stdout } = await execFileAsync(this.binaryPath, ['--version'], {
        timeout: 3000,
      });
      return {
        name: this.name,
        available: true,
        version: stdout.trim(),
        supportsStreaming: true,
        supportsCancellation: true,
      };
    } catch {
      return {
        name: this.name,
        available: false,
        supportsStreaming: true,
        supportsCancellation: true,
      };
    }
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
    const timeoutMs = request.timeoutMs ?? 120_000;

    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let cancelled = false;
      let settled = false;

      const child = spawn(this.binaryPath, ['run', request.prompt], {
        cwd: request.workingDirectory,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      this.activeProcesses.set(request.sessionId, child);

      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeProcesses.delete(request.sessionId);
        resolve({
          sessionId: request.sessionId,
          success: !cancelled && exitCode === 0,
          output: stdout,
          errorOutput: stderr,
          exitCode,
          cancelled,
          durationMs: Date.now() - start,
        });
      };

      const timer = setTimeout(() => {
        cancelled = true;
        child.kill('SIGTERM');
        stderr += `\nExecution timed out after ${timeoutMs}ms.`;
        finish(null);
      }, timeoutMs);

      if (request.signal) {
        request.signal.addEventListener(
          'abort',
          () => {
            cancelled = true;
            child.kill('SIGTERM');
            finish(null);
          },
          { once: true }
        );
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        stderr += err.message;
        finish(1);
      });

      child.on('close', (code) => {
        finish(code);
      });
    });
  }

  async cancelSession(sessionId: string): Promise<boolean> {
    const child = this.activeProcesses.get(sessionId);
    if (!child) {
      return false;
    }
    child.kill('SIGTERM');
    this.activeProcesses.delete(sessionId);
    return true;
  }
}
