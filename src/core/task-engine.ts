import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../db/connection.js';
import { createRepositories, type CreateTaskInput } from '../db/repositories.js';
import { ALL_TASK_TYPES, type EventRecord, type TaskRecord, type TaskStatus } from '../db/types.js';

const ALLOWED_TRANSITIONS: Record<TaskStatus, ReadonlySet<TaskStatus>> = {
  pending: new Set(['planned', 'running', 'blocked', 'cancelled']),
  planned: new Set(['running', 'blocked', 'cancelled']),
  running: new Set(['verifying', 'blocked', 'completed', 'failed', 'cancelled']),
  blocked: new Set(['pending', 'planned', 'running', 'cancelled']),
  verifying: new Set(['completed', 'failed', 'running', 'cancelled']),
  failed: new Set(['pending', 'running', 'cancelled']),
  completed: new Set(),
  cancelled: new Set(),
};

export class TaskLifecycleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskLifecycleError';
  }
}

export class TaskEngine {
  private readonly repos;

  constructor(private readonly db: DatabaseSync) {
    this.repos = createRepositories(db);
  }

  createTask(input: CreateTaskInput): TaskRecord {
    if (!ALL_TASK_TYPES.has(input.type)) {
      throw new TaskLifecycleError(
        `Invalid task type "${String(input.type)}". Allowed types: ${[...ALL_TASK_TYPES].join(', ')}.`
      );
    }
    return withTransaction(this.db, () => {
      const task = this.repos.tasks.create(input);
      this.repos.events.append(
        'task.created',
        { title: task.title, type: task.type, status: task.status },
        { taskId: task.id }
      );
      return task;
    });
  }

  getTask(taskId: string): TaskRecord | undefined {
    return this.repos.tasks.findById(taskId);
  }

  listTasks(projectId: string, status?: TaskStatus): TaskRecord[] {
    return this.repos.tasks.listByProject(projectId, status);
  }

  /** Returns the highest-priority pending/planned task whose dependencies are all completed. */
  getNextReadyTask(projectId: string): TaskRecord | undefined {
    const candidates = this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE project_id = ? AND status IN ('pending', 'planned')
         ORDER BY priority DESC, created_at ASC`
      )
      .all(projectId) as unknown as TaskRecord[];

    return candidates.find((t) => this.areDependenciesSatisfied(t.id));
  }

  /** Atomically claims a task for execution using a compare-and-swap UPDATE. */
  claimForRun(taskId: string): boolean {
    return withTransaction(this.db, () => {
      const task = this.repos.tasks.findById(taskId);
      if (!task) {
        return false;
      }
      if (!this.areDependenciesSatisfied(taskId)) {
        return false;
      }
      const r = this.db
        .prepare(
          `UPDATE tasks SET status='running', updated_at=datetime('now')
           WHERE id=? AND status IN ('pending','planned','failed')`
        )
        .run(taskId);
      if (r.changes === 1) {
        this.repos.events.append(
          'task.status_changed',
          { from: task.status, to: 'running', reason: 'Claimed for run' },
          { taskId }
        );
        return true;
      }
      return false;
    });
  }

  transitionStatus(taskId: string, nextStatus: TaskStatus, reason?: string): TaskRecord {
    return withTransaction(this.db, () => {
      const task = this.repos.tasks.findById(taskId);
      if (!task) {
        throw new TaskLifecycleError(`Task "${taskId}" not found.`);
      }

      if (task.status === nextStatus) {
        return task;
      }

      const allowed = ALLOWED_TRANSITIONS[task.status];
      if (!allowed.has(nextStatus)) {
        throw new TaskLifecycleError(
          `Invalid status transition for task "${taskId}": ${task.status} -> ${nextStatus}`
        );
      }

      if (nextStatus === 'running' && !this.areDependenciesSatisfied(taskId)) {
        throw new TaskLifecycleError(
          `Cannot start task "${taskId}": unresolved dependencies remain.`
        );
      }

      const updated = this.repos.tasks.updateStatus(taskId, nextStatus)!;
      this.repos.events.append(
        'task.status_changed',
        { from: task.status, to: nextStatus, ...(reason ? { reason } : {}) },
        { taskId }
      );

      if (nextStatus === 'failed' || nextStatus === 'cancelled') {
        this.propagateBlockedToDependents(taskId, nextStatus);
      } else if (nextStatus === 'completed') {
        this.unblockReadyDependents(taskId);
      }

      return updated;
    });
  }

  private propagateBlockedToDependents(rootTaskId: string, causeStatus: 'failed' | 'cancelled'): void {
    const queue = [rootTaskId];
    const visited = new Set<string>(queue);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const deps = this.db
        .prepare(
          `SELECT t.id, t.status FROM tasks t
           INNER JOIN task_dependencies d ON d.task_id = t.id
           WHERE d.depends_on_task_id = ?`
        )
        .all(cur) as Array<{ id: string; status: TaskStatus }>;
      for (const dep of deps) {
        if (dep.status === 'pending' || dep.status === 'planned') {
          this.repos.tasks.updateStatus(dep.id, 'blocked');
          this.repos.events.append(
            'task.status_changed',
            { from: dep.status, to: 'blocked', reason: `Blocked by ${causeStatus} dependency ${cur.slice(0, 8)}` },
            { taskId: dep.id }
          );
        }
        if (!visited.has(dep.id)) {
          visited.add(dep.id);
          queue.push(dep.id);
        }
      }
    }
  }

  private unblockReadyDependents(completedTaskId: string): void {
    const queue = [completedTaskId];
    const visited = new Set<string>(queue);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const deps = this.db
        .prepare(
          `SELECT t.id, t.status FROM tasks t
           INNER JOIN task_dependencies d ON d.task_id = t.id
           WHERE d.depends_on_task_id = ?`
        )
        .all(cur) as Array<{ id: string; status: TaskStatus }>;
      for (const dep of deps) {
        if (dep.status === 'blocked') {
          const badCount = (
            this.db
              .prepare(
                `SELECT COUNT(*) AS cnt FROM task_dependencies d
                 INNER JOIN tasks p ON p.id = d.depends_on_task_id
                 WHERE d.task_id = ? AND p.status IN ('failed', 'cancelled', 'blocked')`
              )
              .get(dep.id) as { cnt: number }
          ).cnt;
          if (badCount === 0) {
            this.repos.tasks.updateStatus(dep.id, 'pending');
            this.repos.events.append(
              'task.status_changed',
              { from: 'blocked', to: 'pending', reason: `Unblocked after ${cur.slice(0, 8)} completed` },
              { taskId: dep.id }
            );
            if (!visited.has(dep.id)) {
              visited.add(dep.id);
              queue.push(dep.id);
            }
          }
        }
      }
    }
  }

  cancelTask(taskId: string, reason?: string): TaskRecord {
    return this.transitionStatus(taskId, 'cancelled', reason ?? 'Cancelled by user');
  }

  addDependency(taskId: string, dependsOnTaskId: string): void {
    if (taskId === dependsOnTaskId) {
      throw new TaskLifecycleError('A task cannot depend on itself.');
    }

    if (this.wouldCreateCycle(taskId, dependsOnTaskId)) {
      throw new TaskLifecycleError(
        `Adding dependency ${taskId} -> ${dependsOnTaskId} would create a cycle.`
      );
    }

    withTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id) VALUES (?, ?)`
        )
        .run(taskId, dependsOnTaskId);
      this.repos.events.append(
        'task.dependency_added',
        { dependsOnTaskId },
        { taskId }
      );
    });
  }

  getDependencies(taskId: string): TaskRecord[] {
    return this.db
      .prepare(
        `SELECT t.* FROM tasks t
         INNER JOIN task_dependencies d ON d.depends_on_task_id = t.id
         WHERE d.task_id = ?
         ORDER BY t.created_at ASC`
      )
      .all(taskId) as unknown as TaskRecord[];
  }

  areDependenciesSatisfied(taskId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS pending_count
         FROM task_dependencies d
         INNER JOIN tasks t ON t.id = d.depends_on_task_id
         WHERE d.task_id = ? AND t.status != 'completed'`
      )
      .get(taskId) as { pending_count: number };
    return row.pending_count === 0;
  }

  getHistory(taskId: string): EventRecord[] {
    return this.repos.events.listByTask(taskId);
  }

  private wouldCreateCycle(taskId: string, dependsOnTaskId: string): boolean {
    const visited = new Set<string>();
    const stack = [dependsOnTaskId];

    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current === taskId) {
        return true;
      }
      if (visited.has(current)) {
        continue;
      }
      visited.add(current);

      const deps = this.db
        .prepare('SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ?')
        .all(current) as Array<{ depends_on_task_id: string }>;
      for (const dep of deps) {
        stack.push(dep.depends_on_task_id);
      }
    }

    return false;
  }
}
