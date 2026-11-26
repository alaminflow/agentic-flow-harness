import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { createRepositories } from '../db/repositories.js';
import type { VerificationRecord } from '../db/types.js';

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
}

export interface CheckEvidence {
  name: string;
  passed: boolean;
  exitCode: number;
  failureClass?: 'command_failed' | 'timeout' | 'execution_error';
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
    profile: VerificationProfile
  ): Promise<VerificationResult> {
    if (profile.checks.length === 0) {
      throw new Error(`Verification profile "${profile.name}" has no checks.`);
    }

    const checks: CheckEvidence[] = [];

    for (const check of profile.checks) {
      const start = Date.now();
      try {
        const { stdout, stderr } = await execFileAsync(
          check.command,
          check.args ?? [],
          {
            cwd: workingDirectory,
            timeout: check.timeoutMs ?? 30_000,
            maxBuffer: 1024 * 1024,
          }
        );
        checks.push({
          name: check.name,
          passed: true,
          exitCode: 0,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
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
        const isTimeout = Boolean(execErr.killed);
        const exitCode = typeof execErr.code === 'number' ? execErr.code : 1;
        checks.push({
          name: check.name,
          passed: false,
          exitCode,
          failureClass: isTimeout ? 'timeout' : 'command_failed',
          stdout: (execErr.stdout ?? '').trim(),
          stderr: (execErr.stderr ?? execErr.message ?? '').trim(),
          durationMs: Date.now() - start,
        });
      }
    }

    const failedChecks = checks.filter((c) => !c.passed);
    const passed = failedChecks.length === 0;
    const status = passed ? 'passed' : 'failed';

    const feedback = passed
      ? `All ${checks.length} verification check(s) passed.`
      : failedChecks
          .map(
            (c) =>
              `Check "${c.name}" failed (${c.failureClass}, exit ${c.exitCode}): ${c.stderr || c.stdout || 'no output'}`
          )
          .join('\n');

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
        JSON.stringify(checks)
      );

    this.repos.events.append(
      passed ? 'verification.passed' : 'verification.failed',
      { verificationId: id, profileName: profile.name, failedCount: failedChecks.length },
      { taskId, runId }
    );

    const record = this.db
      .prepare('SELECT * FROM verifications WHERE id = ?')
      .get(id) as unknown as VerificationRecord;

    return { record, passed, checks, feedback };
  }
}
