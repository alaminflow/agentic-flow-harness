import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentAdapter } from '../adapters/types.js';
import { createRepositories } from '../db/repositories.js';
import { retrieveContext } from './context-engine.js';
import { TaskEngine } from './task-engine.js';
import { Verifier, type VerificationProfile } from '../verification/verifier.js';

export interface OrchestrateOptions {
  taskId: string;
  adapter: AgentAdapter;
  verificationProfile?: VerificationProfile;
  maxContextBytes?: number;
}

export interface OrchestrateResult {
  taskId: string;
  runId: string;
  attempts: number;
  status: 'completed' | 'failed';
  summary: string;
}

export class Orchestrator {
  private readonly repos;
  private readonly taskEngine;
  private readonly verifier;

  constructor(private readonly db: DatabaseSync) {
    this.repos = createRepositories(db);
    this.taskEngine = new TaskEngine(db);
    this.verifier = new Verifier(db);
  }

  async runTask(options: OrchestrateOptions): Promise<OrchestrateResult> {
    const task = this.taskEngine.getTask(options.taskId);
    if (!task) {
      throw new Error(`Task "${options.taskId}" not found.`);
    }

    const project = this.repos.projects.findById(task.project_id);
    if (!project) {
      throw new Error(`Project "${task.project_id}" not found.`);
    }

    this.taskEngine.transitionStatus(task.id, 'running', 'Orchestrator started');

    const maxAttempts = Math.max(1, task.retry_budget + 1);
    let lastFeedback = '';
    let lastRunId = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const run = this.repos.runs.create(task.id, options.adapter.name);
      lastRunId = run.id;
      this.repos.runs.updateStatus(run.id, 'running');

      const context = retrieveContext(project.root_path, {
        query: task.title,
        maxBytes: options.maxContextBytes ?? 16_384,
      });

      const prompt = [
        `Task: ${task.title}`,
        `Description: ${task.description}`,
        context.items.length > 0
          ? `Context files: ${context.items.map((i) => i.relativePath).join(', ')}`
          : '',
        lastFeedback ? `Previous attempt feedback:\n${lastFeedback}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const session = await options.adapter.startSession(project.root_path);
      const execResult = await options.adapter.executeTask({
        sessionId: session.id,
        prompt,
        workingDirectory: project.root_path,
      });

      this.saveCheckpoint(run.id, `attempt_${attempt}_executed`, {
        success: execResult.success,
        exitCode: execResult.exitCode,
      });

      if (!execResult.success) {
        lastFeedback = execResult.errorOutput || execResult.output || 'Agent execution failed.';
        this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
        continue;
      }

      if (options.verificationProfile) {
        this.taskEngine.transitionStatus(task.id, 'verifying', `Attempt ${attempt}`);
        const verResult = await this.verifier.runProfile(
          task.id,
          run.id,
          project.root_path,
          options.verificationProfile
        );

        if (!verResult.passed) {
          lastFeedback = verResult.feedback;
          this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
          if (attempt < maxAttempts) {
            this.taskEngine.transitionStatus(task.id, 'running', 'Retrying after verification failure');
          }
          continue;
        }
      }

      this.repos.runs.updateStatus(run.id, 'completed');
      this.taskEngine.transitionStatus(task.id, 'completed', `Succeeded on attempt ${attempt}`);
      return {
        taskId: task.id,
        runId: run.id,
        attempts: attempt,
        status: 'completed',
        summary: `Completed in ${attempt} attempt(s).`,
      };
    }

    this.taskEngine.transitionStatus(task.id, 'failed', lastFeedback || 'Retry budget exhausted');
    return {
      taskId: task.id,
      runId: lastRunId,
      attempts: maxAttempts,
      status: 'failed',
      summary: lastFeedback || 'Retry budget exhausted.',
    };
  }

  private saveCheckpoint(
    runId: string,
    stepName: string,
    state: Record<string, unknown>
  ): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints (id, run_id, step_name, state_json) VALUES (?, ?, ?, ?)`
      )
      .run(crypto.randomUUID(), runId, stepName, JSON.stringify(state));
  }
}
