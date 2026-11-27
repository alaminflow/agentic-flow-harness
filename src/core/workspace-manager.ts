import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceRecord } from '../db/types.js';

const execFileAsync = promisify(execFile);

export interface ChangedFilesSummary {
  modified: string[];
  untracked: string[];
}

export interface LandResult {
  applied: boolean;
  filesApplied: number;
  message: string;
}

const EXCLUDE_PATHSPECS = [
  ':(exclude,glob)node_modules/**',
  ':(exclude,glob)**/node_modules/**',
  ':(exclude,glob)dist/**',
  ':(exclude,glob)**/dist/**',
  ':(exclude,glob).next/**',
  ':(exclude,glob)**/.next/**',
  ':(exclude,glob).turbo/**',
  ':(exclude,glob)**/.turbo/**',
  ':(exclude,glob).afh/**',
  ':(exclude,glob)**/.afh/**',
];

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
    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], { cwd: repoPath });
    return stdout.trim().length > 0;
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

    // Fallback: if a task retried across multiple runs, find the active workspace for any sibling run of the same task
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

    this.db
      .prepare(
        `INSERT INTO workspaces (id, project_id, run_id, path, branch_name, base_commit, status)
         VALUES (?, ?, ?, ?, ?, ?, 'active')`
      )
      .run(id, projectId, runId ?? null, worktreePath, branchName, baseCommit);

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
      ['status', '--porcelain', '--untracked-files=all', '--', '.', ...EXCLUDE_PATHSPECS],
      { cwd: ws.path }
    );
    const modified: string[] = [];
    const untracked: string[] = [];

    for (const line of stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const code = line.slice(0, 2);
      const file = line.slice(3).trim();
      if (code === '??') {
        untracked.push(file);
      } else {
        modified.push(file);
      }
    }
    return { modified, untracked };
  }

  async getDiff(workspaceId: string): Promise<string> {
    const ws = this.getById(workspaceId);
    if (!ws) throw new WorkspaceError(`Workspace "${workspaceId}" not found.`);
    if (!fs.existsSync(ws.path)) {
      return '';
    }

    // Stage intent-to-add so newly created files appear in diff without altering commit history
    await execFileAsync('git', ['add', '-N', '--', '.', ...EXCLUDE_PATHSPECS], { cwd: ws.path });
    const { stdout } = await execFileAsync('git', ['diff', 'HEAD', '--', '.', ...EXCLUDE_PATHSPECS], {
      cwd: ws.path,
      maxBuffer: 50 * 1024 * 1024,
    });
    return stdout;
  }

  /** Safely lands changes from an isolated worktree onto the target repository working tree, then optionally cleans up. */
  async landWorktree(
    workspaceId: string,
    repoPath: string,
    options: { cleanup?: boolean; force?: boolean; commitMessage?: string } = {}
  ): Promise<LandResult> {
    const ws = this.getById(workspaceId);
    if (!ws) throw new WorkspaceError(`Workspace "${workspaceId}" not found.`);
    if (ws.status !== 'active' || !fs.existsSync(ws.path)) {
      throw new WorkspaceError(`Workspace "${workspaceId}" is not active.`);
    }

    if (!options.force && (await this.hasUncommittedChanges(repoPath))) {
      throw new WorkspaceError(
        `Target repository "${repoPath}" has uncommitted changes. Commit or stash them before landing (or pass --force).`
      );
    }

    const changed = await this.getChangedFiles(workspaceId);
    const totalFiles = changed.modified.length + changed.untracked.length;
    if (totalFiles === 0) {
      if (options.cleanup !== false) {
        await this.cleanupWorktree(workspaceId, repoPath);
      }
      return { applied: false, filesApplied: 0, message: 'No changes in worktree to land.' };
    }

    await execFileAsync('git', ['reset', '-q', 'HEAD'], { cwd: ws.path }).catch(() => {});
    await execFileAsync('git', ['add', '-A', '--', '.', ...EXCLUDE_PATHSPECS], { cwd: ws.path });
    const { stdout: patch } = await execFileAsync('git', ['diff', '--cached', '--binary', 'HEAD'], {
      cwd: ws.path,
      maxBuffer: 50 * 1024 * 1024,
    });

    if (patch.trim().length > 0) {
      const applyRes = spawnSync('git', ['apply', '--whitespace=nowarn'], {
        cwd: repoPath,
        input: patch,
        encoding: 'utf8',
      });
      if (applyRes.status !== 0) {
        throw new WorkspaceError(`Failed to apply worktree patch: ${applyRes.stderr}`);
      }
      if (options.commitMessage) {
        await execFileAsync('git', ['add', '-A'], { cwd: repoPath });
        await execFileAsync('git', ['commit', '-m', options.commitMessage], { cwd: repoPath });
      }
    }

    if (options.cleanup !== false) {
      await this.cleanupWorktree(workspaceId, repoPath);
    }

    return {
      applied: true,
      filesApplied: totalFiles,
      message: options.commitMessage
        ? `Applied and committed ${totalFiles} file(s) from worktree to "${repoPath}".`
        : `Applied ${totalFiles} file(s) from worktree to "${repoPath}".`,
    };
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
