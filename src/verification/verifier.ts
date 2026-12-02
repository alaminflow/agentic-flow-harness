import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { createRepositories } from '../db/repositories.js';
import type { VerificationRecord } from '../db/types.js';
import { redactSecrets } from '../core/redact.js';

const execFileAsync = promisify(execFile);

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
      const start = Date.now();
      try {
        const { stdout, stderr } = await execFileAsync(
          check.command,
          check.args ?? [],
          {
            cwd: workingDirectory,
            timeout: check.timeoutMs ?? 300_000,
            maxBuffer: 10 * 1024 * 1024,
            ...(options?.env ? { env: options.env } : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
          }
        );
        checks.push({
          name: check.name,
          passed: true,
          exitCode: 0,
          stdout: tailEvidence(stdout),
          stderr: tailEvidence(stderr),
          durationMs: Date.now() - start,
        });
      } catch (err: unknown) {
        const execErr = err as {
          code?: number | string;
          killed?: boolean;
          stdout?: string;
          stderr?: string;
          message?: string;
        };
        let failureClass: CheckEvidence['failureClass'];
        if (execErr.code === 'ENOENT') failureClass = 'execution_error';
        else if (execErr.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') failureClass = 'output_overflow';
        else if (execErr.killed) failureClass = 'timeout';
        else failureClass = 'command_failed';

        const exitCode = typeof execErr.code === 'number' ? execErr.code : 1;
        checks.push({
          name: check.name,
          passed: false,
          exitCode,
          failureClass,
          stdout: tailEvidence(execErr.stdout ?? ''),
          stderr: tailEvidence(execErr.stderr ?? execErr.message ?? ''),
          durationMs: Date.now() - start,
        });
        if (profile.failFast) {
          break;
        }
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
