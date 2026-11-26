import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceRecord } from '../db/types.js';

const execFileAsync = promisify(execFile);

export class WorkspaceManager {
  constructor(
    private readonly db: DatabaseSync,
    private readonly baseWorktreeDir: string = path.join(os.tmpdir(), 'afh-worktrees')
  ) {}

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

    return this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(id) as unknown as WorkspaceRecord;
  }

  async getDiff(workspaceId: string): Promise<string> {
    const ws = this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(workspaceId) as unknown as WorkspaceRecord | undefined;
    if (!ws) {
      throw new Error(`Workspace "${workspaceId}" not found.`);
    }
    const { stdout } = await execFileAsync('git', ['diff'], { cwd: ws.path });
    return stdout;
  }

  async cleanupWorktree(workspaceId: string, repoPath: string): Promise<void> {
    const ws = this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(workspaceId) as unknown as WorkspaceRecord | undefined;
    if (!ws) {
      throw new Error(`Workspace "${workspaceId}" not found.`);
    }

    if (fs.existsSync(ws.path)) {
      await execFileAsync('git', ['worktree', 'remove', '--force', ws.path], {
        cwd: repoPath,
      });
    }

    this.db
      .prepare(`UPDATE workspaces SET status = 'cleaned' WHERE id = ?`)
      .run(workspaceId);
  }
}
