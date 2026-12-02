import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { createRepositories } from '../db/repositories.js';
import type { VerificationRecord } from '../db/types.js';
import { redactSecrets } from '../core/redact.js';

const MAX_CHECK_BUFFER = 10 * 1024 * 1024;
const KILL_GRACE_MS = 500;

function killProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to direct child kill
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already exited
  }
}

function runCheckCommand(
  check: VerificationCheck,
  cwd: string,
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<{
  passed: boolean;
  exitCode: number;
  failureClass?: CheckEvidence['failureClass'];
  stdout: string;
  stderr: string;
  durationMs: number;
}> {
  const start = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let timedOut = false;
    let aborted = false;
    let overflowed = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(check.command, check.args ?? [], {
      cwd,
      ...(env ? { env } : {}),
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const terminate = () => {
      killProcessGroup(child, 'SIGTERM');
      if (!killTimer) {
        killTimer = setTimeout(() => {
          killProcessGroup(child, 'SIGKILL');
        }, KILL_GRACE_MS);
        killTimer.unref?.();
      }
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    const timeoutMs = check.timeoutMs ?? 300_000;
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timer.unref?.();

    const finish = (
      exitCode: number,
      failureClass?: CheckEvidence['failureClass'],
      extraErr?: string
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({
        passed: !failureClass && exitCode === 0,
        exitCode,
        ...(failureClass ? { failureClass } : {}),
        stdout,
        stderr: extraErr ? (stderr ? `${stderr}\n${extraErr}` : extraErr) : stderr,
        durationMs: Date.now() - start,
      });
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_CHECK_BUFFER) {
        overflowed = true;
        terminate();
        return;
      }
      stdout += chunk.toString('utf8');
      if (stdout.length > 60_000) stdout = stdout.slice(-60_000);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_CHECK_BUFFER) {
        overflowed = true;
        terminate();
        return;
      }
      stderr += chunk.toString('utf8');
      if (stderr.length > 60_000) stderr = stderr.slice(-60_000);
    });

    child.on('error', (err) => {
      finish(1, 'execution_error', err.message);
    });

    child.on('close', (code) => {
      const exitCode = code ?? 1;
      if (overflowed) {
        finish(1, 'output_overflow', 'output exceeded 10MB — the check may have failed due to truncation');
      } else if (aborted) {
        finish(1, 'execution_error', 'Verification aborted.');
      } else if (timedOut) {
        finish(1, 'timeout');
      } else if (exitCode !== 0) {
        finish(exitCode, 'command_failed');
      } else {
        finish(0);
      }
    });
  });
}

export interface VerificationCheck {
  name: string;
  command: string;
  args?: string[];
  timeoutMs?: number;
}

export interface VerificationProfile {
  name: string;
  checks: VerificationCheck[];
  failFast?: boolean;
}

export interface CheckEvidence {
  name: string;
  passed: boolean;
  exitCode: number;
  failureClass?: 'command_failed' | 'timeout' | 'execution_error' | 'output_overflow';
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface VerificationResult {
  record: VerificationRecord;
  passed: boolean;
  checks: CheckEvidence[];
  feedback: string;
}

export class Verifier {
  private readonly repos;

  constructor(private readonly db: DatabaseSync) {
    this.repos = createRepositories(db);
  }

  async runProfile(
    taskId: string,
    runId: string,
    workingDirectory: string,
    profile: VerificationProfile,
    options?: { env?: NodeJS.ProcessEnv; signal?: AbortSignal }
  ): Promise<VerificationResult> {
    if (profile.checks.length === 0) {
      throw new Error(`Verification profile "${profile.name}" has no checks.`);
    }

    const tailEvidence = (s: string): string => {
      const trimmed = s.trim();
      return trimmed.length > 50_000 ? trimmed.slice(-50_000) : trimmed;
    };

    const checks: CheckEvidence[] = [];

    for (const check of profile.checks) {
      if (options?.signal?.aborted) {
        checks.push({
          name: check.name,
          passed: false,
          exitCode: 1,
          failureClass: 'execution_error',
          stdout: '',
          stderr: 'Verification aborted.',
          durationMs: 0,
        });
        break;
      }
      const res = await runCheckCommand(check, workingDirectory, options?.env, options?.signal);
      checks.push({
        name: check.name,
        passed: res.passed,
        exitCode: res.exitCode,
        ...(res.failureClass ? { failureClass: res.failureClass } : {}),
        stdout: tailEvidence(res.stdout),
        stderr: tailEvidence(res.stderr),
        durationMs: res.durationMs,
      });
      if (!res.passed && profile.failFast) {
        break;
      }
    }

    const failedChecks = checks.filter((c) => !c.passed);
    const passed = failedChecks.length === 0;
    const status = passed ? 'passed' : 'failed';

    const redactedChecks = checks.map((c) => ({
      ...c,
      stdout: redactSecrets(c.stdout),
      stderr: redactSecrets(c.stderr),
    }));
    const rawFeedback = passed
      ? `All ${checks.length} verification check(s) passed.`
      : failedChecks
          .map(
            (c) =>
              `Check "${c.name}" failed (${c.failureClass}, exit ${c.exitCode}): ${c.stderr || c.stdout || 'no output'}`
          )
          .join('\n');
    const feedback = redactSecrets(rawFeedback);

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO verifications (id, task_id, run_id, profile_name, status, summary, evidence_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        taskId,
        runId,
        profile.name,
        status,
        feedback,
        JSON.stringify(redactedChecks)
      );

    this.repos.events.append(
      passed ? 'verification.passed' : 'verification.failed',
      { verificationId: id, profileName: profile.name, failedCount: failedChecks.length },
      { taskId, runId }
    );

    const record = this.db
      .prepare('SELECT * FROM verifications WHERE id = ?')
      .get(id) as unknown as VerificationRecord;

    return { record, passed, checks: redactedChecks, feedback };
  }
}
