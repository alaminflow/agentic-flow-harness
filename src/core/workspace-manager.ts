import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceRecord } from '../db/types.js';
import { SECRET_PATTERNS } from './secrets.js';

const execFileAsync = promisify(execFile);

export interface ChangedFilesSummary {
  modified: string[];
  untracked: string[];
}

export interface LandResult {
  applied: boolean;
  filesApplied: number;
  message: string;
  commitSha?: string;
}

const IGNORED_SEGMENT_RE = /(^|\/)(node_modules|dist|\.next|\.turbo|\.afh)(\/|$)/;
const SECRET_FILE_RE = /(^|\/)\.env(\.[^/]+)?$/;
const ALLOWED_ENV_RE = /(^|\/)\.env\.(example|sample|template)$/;
const TEST_PATH_RE = /(\.(test|spec)\.[jt]sx?$)|(^|\/)(test|tests|__tests__|spec|specs)\//;
// Obvious fixture values used by test suites must not block landing. High-confidence
// token shapes (AWS, GitHub, private keys…) are still flagged everywhere.
const PLACEHOLDER_VALUE_RE =
  /(example|sample|dummy|placeholder|changeme|change-me|strong-password|weak-password|test-password|test-secret|not-a-real|redacted|your[-_]?password)/i;
const GENERIC_SECRET_VALUE_RE =
  /\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD)\s*[:=]\s*(['"]?)([^'"\s,;)]+)/i;

/** `password: DEFAULT_ADMIN_PASSWORD` or `password: values.password` references a variable/property — not a leaked value. */
function isGenericSecretReference(content: string): boolean {
  const match = GENERIC_SECRET_VALUE_RE.exec(content);
  if (!match?.[2]) return false;
  const quote = match[1] ?? '';
  const value = match[2];
  if (/^[A-Z][A-Z0-9_]*$/.test(value)) return true;
  if (/^(process\.env|import\.meta\.env|env\.|config\.|os\.environ|System\.getenv|Deno\.env)/.test(value)) {
    return true;
  }
  if (!quote && /^[A-Za-z_$][A-Za-z0-9_$]*(?:\??\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(value)) {
    return true;
  }
  return value.startsWith('${') || value.startsWith('<');
}

export function scanChangesForSecrets(files: string[], patch: string, wsPath?: string): string[] {
  const findings: string[] = [];
  for (const file of files) {
    if (SECRET_FILE_RE.test(file) && !ALLOWED_ENV_RE.test(file)) {
      findings.push(`Sensitive env file "${file}"`);
    }
  }
  let currentFile: string | undefined;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6);
      continue;
    }
    if (line.startsWith('+++ ')) {
      currentFile = undefined;
      continue;
    }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    const content = line.slice(1);
    const inTestFile = currentFile !== undefined && TEST_PATH_RE.test(currentFile);
    for (const { label, re } of SECRET_PATTERNS) {
      if (!re.test(content)) continue;
      if (
        label === 'Generic secret assignment' &&
        (inTestFile ||
          PLACEHOLDER_VALUE_RE.test(content) ||
          isGenericSecretReference(content))
      ) {
        continue;
      }
      findings.push(label);
    }
  }
  if (wsPath && (patch.includes('GIT binary patch') || patch.includes('Binary files '))) {
    const MAX_BIN_SCAN = 5 * 1024 * 1024;
    for (const file of files) {
      const fullPath = path.join(wsPath, file);
      try {
        const st = fs.statSync(fullPath);
        if (!st.isFile() || st.size > MAX_BIN_SCAN) continue;
        const buf = fs.readFileSync(fullPath);
        if (!buf.includes(0)) continue;
        const text = buf.toString('latin1');
        for (const { label, re } of SECRET_PATTERNS) {
          if (re.test(text)) {
            findings.push(`${label} (binary: ${file})`);
          }
        }
      } catch {
        // Ignore unreadable file
      }
    }
  }
  return [...new Set(findings)];
}

function isExcludedPath(relPath: string): boolean {
  return IGNORED_SEGMENT_RE.test(relPath);
}

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export class WorkspaceManager {
  constructor(
    private readonly db: DatabaseSync,
    private readonly baseWorktreeDir: string = path.join(os.tmpdir(), 'afh-worktrees')
  ) {}

  async hasUncommittedChanges(repoPath: string): Promise<boolean> {
    if (!fs.existsSync(path.join(repoPath, '.git'))) {
      return false;
    }
    // The harness-managed .afh/ directory is intentionally untracked (and often
    // gitignored); it must not block landing. Every other tracked or untracked
    // change still does, and path collisions fail the cherry-pick atomically.
    const { stdout } = await execFileAsync(
      'git',
      ['status', '--porcelain', '--untracked-files=all'],
      { cwd: repoPath }
    );
    return stdout
      .split('\n')
      .map((line) => line.trimEnd())
      .filter(Boolean)
      .some((line) => {
        const file = line.slice(3).trim();
        return file !== '' && file !== '.afh' && !file.startsWith('.afh/');
      });
  }

  getById(workspaceId: string): WorkspaceRecord | undefined {
    return this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(workspaceId) as unknown as WorkspaceRecord | undefined;
  }

  getByRunId(runId: string): WorkspaceRecord | undefined {
    const direct = this.db
      .prepare('SELECT * FROM workspaces WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(runId) as unknown as WorkspaceRecord | undefined;
    if (direct) return direct;

    return this.db
      .prepare(
        `SELECT w.* FROM workspaces w
         INNER JOIN runs r1 ON r1.id = w.run_id
         INNER JOIN runs r2 ON r2.task_id = r1.task_id
         WHERE r2.id = ?
         ORDER BY w.created_at DESC LIMIT 1`
      )
      .get(runId) as unknown as WorkspaceRecord | undefined;
  }

  attachRun(workspaceId: string, runId: string): void {
    this.db
      .prepare('UPDATE workspaces SET run_id = ? WHERE id = ?')
      .run(runId, workspaceId);
  }

  async createWorktree(
    projectId: string,
    repoPath: string,
    branchName: string,
    runId?: string
  ): Promise<WorkspaceRecord> {
    const id = crypto.randomUUID();
    const worktreePath = path.join(this.baseWorktreeDir, id);
    fs.mkdirSync(this.baseWorktreeDir, { recursive: true });

    const { stdout: headOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: repoPath,
    });
    const baseCommit = headOut.trim();

    await execFileAsync(
      'git',
      ['worktree', 'add', '-b', branchName, worktreePath],
      { cwd: repoPath }
    );

    try {
      this.db
        .prepare(
          `INSERT INTO workspaces (id, project_id, run_id, path, branch_name, base_commit, status)
           VALUES (?, ?, ?, ?, ?, ?, 'active')`
        )
        .run(id, projectId, runId ?? null, worktreePath, branchName, baseCommit);
    } catch (err) {
      await execFileAsync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repoPath }).catch(() => {});
      await execFileAsync('git', ['branch', '-D', branchName], { cwd: repoPath }).catch(() => {});
      throw err;
    }

    return this.getById(id)!;
  }

  async getChangedFiles(workspaceId: string): Promise<ChangedFilesSummary> {
    const ws = this.getById(workspaceId);
    if (!ws) throw new WorkspaceError(`Workspace "${workspaceId}" not found.`);
    if (!fs.existsSync(ws.path)) {
      return { modified: [], untracked: [] };
    }

    const { stdout } = await execFileAsync(
      'git',
      ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
      { cwd: ws.path, maxBuffer: 20 * 1024 * 1024 }
    );
    const modified: string[] = [];
    const untracked: string[] = [];

    const entries = stdout.split('\0');
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || entry.length < 4) continue;
      const code = entry.slice(0, 2);
      const file = entry.slice(3);
      if (code[0] === 'R' || code[0] === 'C') {
        i++; // Skip original path in NUL-separated rename/copy entry
      }
      if (!file || isExcludedPath(file)) continue;
      if (code === '??') {
        untracked.push(file);
      } else {
        modified.push(file);
      }
    }
    return { modified, untracked };
  }

  private async stageChangedFiles(wsPath: string, files: string[], intentOnly: boolean): Promise<void> {
    if (files.length === 0) return;
    const flags = intentOnly ? ['add', '-N', '--'] : ['add', '-A', '--'];
    const CHUNK = 200;
    for (let i = 0; i < files.length; i += CHUNK) {
      await execFileAsync('git', [...flags, ...files.slice(i, i + CHUNK)], { cwd: wsPath });
    }
  }

  async getDiff(workspaceId: string): Promise<string> {
    const ws = this.getById(workspaceId);
    if (!ws) throw new WorkspaceError(`Workspace "${workspaceId}" not found.`);
    if (!fs.existsSync(ws.path)) {
      return '';
    }

    const changed = await this.getChangedFiles(workspaceId);
    const allFiles = [...changed.modified, ...changed.untracked];
    if (allFiles.length === 0) return '';

    await this.stageChangedFiles(ws.path, changed.untracked, true);
    const { stdout } = await execFileAsync('git', ['diff', 'HEAD', '--', ...allFiles], {
      cwd: ws.path,
      maxBuffer: 50 * 1024 * 1024,
    });
    return stdout;
  }

  /** Safely lands changes from an isolated worktree onto the target repository working tree, then optionally cleans up. */
  async landWorktree(
    workspaceId: string,
    repoPath: string,
    options: {
      cleanup?: boolean;
      force?: boolean;
      allowDirty?: boolean;
      allowTampered?: boolean;
      allowSecrets?: boolean;
      allowUnverified?: boolean;
      commitMessage?: string;
    } = {}
  ): Promise<LandResult> {
    const ws = this.getById(workspaceId);
    if (!ws) throw new WorkspaceError(`Workspace "${workspaceId}" not found.`);
    if (ws.status !== 'active' || !fs.existsSync(ws.path)) {
      throw new WorkspaceError(`Workspace "${workspaceId}" is not active.`);
    }

    const allowDirty = Boolean(options.allowDirty ?? options.force);
    const allowTampered = Boolean(options.allowTampered ?? options.force);
    const allowSecrets = Boolean(options.allowSecrets ?? options.force);
    const allowUnverified = Boolean(options.allowUnverified ?? options.force);

    if (!allowDirty && (await this.hasUncommittedChanges(repoPath))) {
      throw new WorkspaceError(
        `Target repository "${repoPath}" has uncommitted tracked changes. Commit or stash them before landing (or pass --allow-dirty).`
      );
    }

    if (ws.run_id) {
      const runRow = this.db
        .prepare(`SELECT status, task_id, requires_force_land FROM runs WHERE id = ?`)
        .get(ws.run_id) as { status?: string; task_id?: string; requires_force_land?: number } | undefined;

      if (!allowUnverified) {
        if (!runRow || runRow.status !== 'completed') {
          throw new WorkspaceError(
            `Cannot land run "${ws.run_id.slice(0, 8)}": run status is "${runRow?.status ?? 'unknown'}" (expected "completed"). Pass --allow-unverified to override.`
          );
        }
        const taskRow = runRow.task_id
          ? (this.db.prepare(`SELECT type FROM tasks WHERE id = ?`).get(runRow.task_id) as { type?: string } | undefined)
          : undefined;
        const verRows = this.db
          .prepare(`SELECT status FROM verifications WHERE run_id = ? ORDER BY created_at DESC`)
          .all(ws.run_id) as Array<{ status: string }>;
        const hasPassedVerification = verRows.some((v) => v.status === 'passed');
        const hasFailedVerification = verRows.some((v) => v.status !== 'passed');
        const requiresCodeVerification = taskRow?.type
          ? ['feature', 'bug-fix', 'refactor', 'test'].includes(taskRow.type)
          : false;
        if (hasFailedVerification || (requiresCodeVerification && !hasPassedVerification)) {
          throw new WorkspaceError(
            `Cannot land run "${ws.run_id.slice(0, 8)}": verification has not passed. Pass --allow-unverified to override.`
          );
        }
      }

      if (!allowTampered && runRow?.requires_force_land === 1) {
        throw new WorkspaceError(
          `verification config was modified; inspect with afh diff and pass --allow-tampered (or --force)`
        );
      }
    }

    const changed = await this.getChangedFiles(workspaceId);
    const allFiles = [...changed.modified, ...changed.untracked];
    const totalFiles = allFiles.length;
    if (totalFiles === 0) {
      if (options.cleanup !== false) {
        await this.cleanupWorktree(workspaceId, repoPath);
      }
      return { applied: false, filesApplied: 0, message: 'No changes in worktree to land.' };
    }

    await execFileAsync('git', ['reset', '-q', 'HEAD'], { cwd: ws.path }).catch(() => {});
    await this.stageChangedFiles(ws.path, allFiles, false);

    const { stdout: patch } = await execFileAsync('git', ['diff', '--cached', '--binary', 'HEAD'], {
      cwd: ws.path,
      maxBuffer: 50 * 1024 * 1024,
    });

    if (!allowSecrets) {
      const secretFindings = scanChangesForSecrets(allFiles, patch, ws.path);
      if (secretFindings.length > 0) {
        throw new WorkspaceError(
          `Blocked landing due to potential secret(s): ${secretFindings.join(', ')}. Inspect with "afh diff" or pass --allow-secrets to override.`
        );
      }
    }

    if (patch.trim().length > 0) {
      const commitMsg = options.commitMessage ?? 'afh: landed changes';
      try {
        await execFileAsync('git', ['commit', '-m', commitMsg], { cwd: ws.path });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Author identity unknown|unable to auto-detect email|user\.name|user\.email/i.test(msg)) {
          throw new WorkspaceError('Failed to commit worktree changes: configure git user.name/user.email.');
        }
        throw new WorkspaceError(`Failed to commit worktree changes: ${msg}`);
      }

      const { stdout: wtShaOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: ws.path });
      const worktreeCommitSha = wtShaOut.trim();
      const { stdout: headBeforeOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoPath });
      const headBefore = headBeforeOut.trim();

      try {
        await execFileAsync('git', ['cherry-pick', '-x', worktreeCommitSha], { cwd: repoPath });
      } catch (err) {
        let conflicted: string[] = [];
        try {
          const { stdout: uOut } = await execFileAsync(
            'git',
            ['diff', '--name-only', '--diff-filter=U'],
            { cwd: repoPath }
          );
          conflicted = uOut
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
        } catch {
          // Ignore diff error
        }
        await execFileAsync('git', ['cherry-pick', '--abort'], { cwd: repoPath }).catch(() => {});
        // Roll back the temporary worktree commit so diff/retry still see the changes (E1)
        await execFileAsync('git', ['reset', '--soft', 'HEAD~1'], { cwd: ws.path }).catch(() => {});
        const detail =
          conflicted.length > 0
            ? `conflicted file(s): ${conflicted.join(', ')}`
            : err instanceof Error
              ? err.message
              : String(err);
        throw new WorkspaceError(`Failed to land worktree changes cleanly (${detail}).`);
      }

      let commitSha: string | undefined;
      if (options.commitMessage) {
        const { stdout: revOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoPath });
        commitSha = revOut.trim();
        this.db
          .prepare(`UPDATE workspaces SET land_commit_sha = ? WHERE id = ?`)
          .run(commitSha, workspaceId);
      } else {
        const { stdout: parentOut } = await execFileAsync('git', ['rev-parse', 'HEAD~1'], { cwd: repoPath }).catch(() => ({ stdout: '' }));
        if (parentOut.trim() !== headBefore) {
          throw new WorkspaceError('Target repository HEAD moved concurrently during non-commit land; aborting reset.');
        }
        await execFileAsync('git', ['reset', '--soft', 'HEAD~1'], { cwd: repoPath });
      }

      if (options.cleanup !== false) {
        await this.cleanupWorktree(workspaceId, repoPath);
      }

      return {
        applied: true,
        filesApplied: totalFiles,
        ...(commitSha ? { commitSha } : {}),
        message: options.commitMessage
          ? `Applied and committed ${totalFiles} file(s) from worktree to "${repoPath}".`
          : `Applied ${totalFiles} file(s) from worktree to "${repoPath}".`,
      };
    }

    if (options.cleanup !== false) {
      await this.cleanupWorktree(workspaceId, repoPath);
    }

    return {
      applied: true,
      filesApplied: totalFiles,
      message: `Applied ${totalFiles} file(s) from worktree to "${repoPath}".`,
    };
  }

  async undoCommit(commitSha: string, repoPath: string): Promise<string> {
    try {
      await execFileAsync('git', ['revert', '--no-edit', commitSha], { cwd: repoPath });
    } catch (err) {
      await execFileAsync('git', ['revert', '--abort'], { cwd: repoPath }).catch(() => {});
      throw new WorkspaceError(
        `Failed to revert commit "${commitSha.slice(0, 8)}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoPath });
    return stdout.trim();
  }

  async cleanupWorktree(workspaceId: string, repoPath: string): Promise<void> {
    const ws = this.getById(workspaceId);
    if (!ws) throw new WorkspaceError(`Workspace "${workspaceId}" not found.`);

    if (fs.existsSync(ws.path)) {
      await execFileAsync('git', ['worktree', 'remove', '--force', ws.path], {
        cwd: repoPath,
      });
    }
    if (ws.branch_name) {
      try {
        await execFileAsync('git', ['branch', '-D', ws.branch_name], { cwd: repoPath });
      } catch {
        // Branch may already be deleted
      }
    }

    this.db
      .prepare(`UPDATE workspaces SET status = 'cleaned' WHERE id = ?`)
      .run(workspaceId);
  }
}
