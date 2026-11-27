import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentAdapter } from '../adapters/types.js';
import { createRepositories } from '../db/repositories.js';
import type { CheckpointRecord, ProjectRecord, TaskRecord } from '../db/types.js';
import { loadConfig, type WorkspaceMode } from './config.js';
import { retrieveContext } from './context-engine.js';
import { MemoryStore } from './memory-store.js';
import { buildExecutionPrompt } from './prompt-builder.js';
import type { ProjectProfile } from './project-registry.js';
import { RunReporter } from './reporter.js';
import { TaskEngine } from './task-engine.js';
import { WorkspaceManager } from './workspace-manager.js';
import { Verifier, type CheckEvidence, type VerificationCheck, type VerificationProfile } from '../verification/verifier.js';
import { loadSkillsFromDisk } from '../workflows/loader.js';
import { registerDefaultWorkflows, WorkflowRegistry } from '../workflows/registry.js';
import { McpRegistry } from '../mcp/registry.js';

export interface OrchestrateOptions {
  taskId: string;
  adapter: AgentAdapter;
  model?: string;
  workflowName?: string;
  workspaceMode?: WorkspaceMode;
  verificationProfile?: VerificationProfile;
  maxContextBytes?: number;
  timeoutMs?: number;
  homeDir?: string;
  worktreeBaseDir?: string;
  onOutput?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface PlanResult {
  taskId: string;
  projectId: string;
  contextFiles: string[];
  suggestedChecks: VerificationCheck[];
  summary: string;
}

export interface OrchestrateResult {
  taskId: string;
  runId: string;
  attempts: number;
  status: 'completed' | 'failed' | 'cancelled';
  summary: string;
  workspaceId?: string;
  reportPath?: string;
  changedFiles?: string[];
}

export class Orchestrator {
  private readonly repos;
  private readonly taskEngine;
  private readonly verifier;
  private readonly memoryStore;
  private readonly reporter;

  constructor(private readonly db: DatabaseSync) {
    this.repos = createRepositories(db);
    this.taskEngine = new TaskEngine(db);
    this.verifier = new Verifier(db);
    this.memoryStore = new MemoryStore(db);
    this.reporter = new RunReporter(db);
  }

  /** Inspects project & context, prepares verification checks, and transitions task to 'planned'. */
  planTask(taskId: string): PlanResult {
    const task = this.taskEngine.getTask(taskId);
    if (!task) throw new Error(`Task "${taskId}" not found.`);
    const project = this.repos.projects.findById(task.project_id);
    if (!project) throw new Error(`Project "${task.project_id}" not found.`);

    const bundle = retrieveContext(project.root_path, {
      query: `${task.title} ${task.description}`,
      maxBytes: 16_384,
    });
    const cfg = loadConfig(process.env, project.root_path);
    const profile = this.resolveVerificationProfile(project, cfg.verificationChecks, true);
    const suggestedChecks = profile?.checks ?? [];
    const contextFiles = bundle.items.map((i) => i.relativePath);

    if (task.status === 'pending') {
      this.taskEngine.transitionStatus(task.id, 'planned', 'Planned by Orchestrator');
    }

    this.repos.events.append(
      'task.planned',
      { contextFiles, checks: suggestedChecks.map((c) => c.name) },
      { taskId: task.id }
    );

    return {
      taskId: task.id,
      projectId: project.id,
      contextFiles,
      suggestedChecks,
      summary: `Planned with ${contextFiles.length} context file(s) and ${suggestedChecks.length} check(s).`,
    };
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

    return this.executeLoop(task, project, options, 1, '');
  }

  /** Resumes a failed or paused run from its last checkpoint and existing workspace. */
  async resumeRun(
    runId: string,
    adapter: AgentAdapter,
    overrides?: Partial<Omit<OrchestrateOptions, 'taskId' | 'adapter'>>
  ): Promise<OrchestrateResult> {
    const prevRun = this.repos.runs.findById(runId);
    if (!prevRun) throw new Error(`Run "${runId}" not found.`);

    const task = this.taskEngine.getTask(prevRun.task_id);
    if (!task) throw new Error(`Task "${prevRun.task_id}" not found.`);
    if (task.status === 'completed' || task.status === 'cancelled') {
      throw new Error(`Task "${task.id}" is already ${task.status} and cannot be resumed.`);
    }

    const project = this.repos.projects.findById(task.project_id);
    if (!project) throw new Error(`Project "${task.project_id}" not found.`);

    const wsMgr = new WorkspaceManager(this.db, overrides?.worktreeBaseDir);
    const existingWs = wsMgr.getByRunId(runId);

    const lastCheckpoint = this.db
      .prepare('SELECT * FROM checkpoints WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(runId) as unknown as CheckpointRecord | undefined;

    const prevSessions = this.repos.sessions.listByRun(runId);
    const lastExternalSessionId = prevSessions.at(-1)?.external_session_id ?? undefined;
    const prevFeedback = prevRun.error_message || (lastCheckpoint ? `Resumed after checkpoint: ${lastCheckpoint.step_name}` : '');

    return this.executeLoop(
      task,
      project,
      {
        taskId: task.id,
        adapter,
        ...overrides,
      },
      1,
      prevFeedback,
      existingWs?.status === 'active' ? existingWs.id : undefined,
      lastExternalSessionId
    );
  }

  /** Cancels a running task/run cleanly. */
  async stopRun(runId: string, adapter?: AgentAdapter): Promise<void> {
    const run = this.repos.runs.findById(runId);
    if (!run) throw new Error(`Run "${runId}" not found.`);

    const sessions = this.repos.sessions.listByRun(runId);
    for (const s of sessions) {
      if (s.status === 'active') {
        if (adapter) {
          await adapter.cancelSession(s.id);
        }
        this.repos.sessions.update(s.id, 'cancelled');
      }
    }
    this.repos.runs.updateStatus(runId, 'cancelled', 'Stopped by user');

    const task = this.taskEngine.getTask(run.task_id);
    if (task && task.status !== 'completed' && task.status !== 'cancelled') {
      this.taskEngine.transitionStatus(task.id, 'cancelled', 'Run stopped by user');
    }
  }

  private async executeLoop(
    task: TaskRecord,
    project: ProjectRecord,
    options: OrchestrateOptions,
    startAttempt: number,
    initialFeedback: string,
    existingWorkspaceId?: string,
    initialExternalSessionId?: string
  ): Promise<OrchestrateResult> {
    const cfg = loadConfig(process.env, project.root_path);
    const homeDir = options.homeDir ?? cfg.homeDir;
    const verificationProfile =
      options.verificationProfile ?? this.resolveVerificationProfile(project, cfg.verificationChecks);

    // Default to 'in-place' for mock adapter unless explicitly requested, so unit tests never mutate live repo
    const effectiveWorkspaceMode: WorkspaceMode =
      options.workspaceMode ??
      (options.adapter.name === 'mock' ? 'in-place' : cfg.defaultWorkspaceMode);

    if (task.status !== 'running') {
      this.taskEngine.transitionStatus(task.id, 'running', 'Orchestrator started');
    }

    const wfReg = new WorkflowRegistry();
    registerDefaultWorkflows(wfReg);
    loadSkillsFromDisk(wfReg, homeDir, project.root_path);
    const workflow = options.workflowName
      ? wfReg.getWorkflow(options.workflowName)
      : wfReg.getWorkflow(task.type);

    const wsMgr = new WorkspaceManager(this.db, options.worktreeBaseDir);
    let workspaceId = existingWorkspaceId;
    let workingDir = project.root_path;

    const maxAttempts = Math.max(1, task.retry_budget + 1);
    let lastFeedback = initialFeedback;
    let lastRunId = '';
    let lastOutput = '';
    let lastChecks: CheckEvidence[] = [];
    let externalSessionId = initialExternalSessionId;

    for (let attempt = startAttempt; attempt <= maxAttempts; attempt++) {
      const run = this.repos.runs.create(task.id, options.adapter.name);
      lastRunId = run.id;
      this.repos.runs.updateStatus(run.id, 'running');

      // Set up isolated git worktree on first attempt if in worktree mode inside a git repo
      if (
        effectiveWorkspaceMode === 'worktree' &&
        !workspaceId &&
        fs.existsSync(path.join(project.root_path, '.git'))
      ) {
        const branchName = `afh/${task.id.slice(0, 8)}-${run.id.slice(0, 6)}`;
        const ws = await wsMgr.createWorktree(project.id, project.root_path, branchName, run.id);
        workspaceId = ws.id;
        workingDir = ws.path;
      } else if (workspaceId) {
        const existing = wsMgr.getById(workspaceId);
        if (existing && fs.existsSync(existing.path)) {
          workingDir = existing.path;
          wsMgr.attachRun(workspaceId, run.id);
        }
      }

      const context = retrieveContext(workingDir, {
        query: `${task.title} ${task.description}`,
        maxBytes: options.maxContextBytes ?? 24_576,
      });

      this.saveCheckpoint(run.id, `attempt_${attempt}_context_assembled`, {
        workingDir,
        workspaceId: workspaceId ?? null,
        contextBytes: context.totalBytes,
      });

      const memories = this.memoryStore.search('', project.id);
      const selectedSkills = this.selectSkillsForWorkflow(wfReg, workflow?.requiredSkills ?? []);
      const mcpServers = new McpRegistry(homeDir, project.root_path)
        .listEnabledServers()
        .map((m) => ({ name: m.name, description: m.config.description }));
      const prompt = buildExecutionPrompt({
        project,
        task,
        context,
        memories,
        workflow,
        skills: selectedSkills,
        mcpServers,
        previousFeedback: lastFeedback || undefined,
      });

      const session = await options.adapter.startSession(workingDir);
      const sessionRow = this.repos.sessions.create(run.id, options.adapter.name, externalSessionId);

      const execResult = await options.adapter.executeTask({
        sessionId: session.id,
        prompt,
        workingDirectory: workingDir,
        model: options.model ?? cfg.defaultModel,
        externalSessionId,
        isolatedWorkspace: Boolean(workspaceId),
        timeoutMs: options.timeoutMs ?? cfg.defaultTimeoutMs,
        signal: options.signal,
        onOutput: options.onOutput,
      });

      if (execResult.externalSessionId) {
        externalSessionId = execResult.externalSessionId;
      }
      lastOutput = execResult.output || execResult.errorOutput;

      this.repos.sessions.update(
        sessionRow.id,
        execResult.cancelled ? 'cancelled' : execResult.success ? 'completed' : 'failed',
        externalSessionId
      );

      this.saveCheckpoint(run.id, `attempt_${attempt}_agent_executed`, {
        success: execResult.success,
        exitCode: execResult.exitCode,
        cancelled: execResult.cancelled,
        externalSessionId: externalSessionId ?? null,
      });

      if (execResult.cancelled) {
        this.repos.runs.updateStatus(run.id, 'cancelled', 'Execution cancelled');
        this.taskEngine.transitionStatus(task.id, 'cancelled', 'Execution cancelled');
        const report = this.writeReport(homeDir, project, task, run.id, options.adapter.name, attempt, 'cancelled', 'Execution cancelled.', workspaceId, wsMgr, lastChecks, lastOutput);
        return {
          taskId: task.id,
          runId: run.id,
          attempts: attempt,
          status: 'cancelled',
          summary: 'Execution cancelled.',
          workspaceId,
          reportPath: report.path,
        };
      }

      if (!execResult.success) {
        lastFeedback = execResult.errorOutput || execResult.output || 'Agent execution failed.';
        this.repos.runs.updateStatus(run.id, 'failed', lastFeedback);
        if (execResult.quotaExceeded) {
          break;
        }
        continue;
      }

      if (verificationProfile && verificationProfile.checks.length > 0) {
        this.taskEngine.transitionStatus(task.id, 'verifying', `Attempt ${attempt}`);
        const verResult = await this.verifier.runProfile(
          task.id,
          run.id,
          workingDir,
          verificationProfile
        );
        lastChecks = verResult.checks;

        this.saveCheckpoint(run.id, `attempt_${attempt}_verified`, {
          passed: verResult.passed,
          verificationId: verResult.record.id,
        });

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

      const changedFiles = workspaceId ? await this.collectChangedList(wsMgr, workspaceId) : [];
      const summary = `Completed in ${attempt} attempt(s).`;
      const report = this.writeReport(homeDir, project, task, run.id, options.adapter.name, attempt, 'completed', summary, workspaceId, wsMgr, lastChecks, lastOutput, changedFiles);

      return {
        taskId: task.id,
        runId: run.id,
        attempts: attempt,
        status: 'completed',
        summary,
        ...(workspaceId ? { workspaceId } : {}),
        reportPath: report.path,
        changedFiles,
      };
    }

    const failSummary = lastFeedback || 'Retry budget exhausted.';
    if (this.taskEngine.getTask(task.id)?.status !== 'failed') {
      this.taskEngine.transitionStatus(task.id, 'failed', failSummary);
    }
    const changedFiles = workspaceId ? await this.collectChangedList(wsMgr, workspaceId) : [];
    if (workspaceId && changedFiles.length === 0) {
      await wsMgr.cleanupWorktree(workspaceId, project.root_path).catch(() => {});
      workspaceId = undefined;
    }
    const report = this.writeReport(homeDir, project, task, lastRunId, options.adapter.name, maxAttempts, 'failed', failSummary, workspaceId, wsMgr, lastChecks, lastOutput, changedFiles);

    return {
      taskId: task.id,
      runId: lastRunId,
      attempts: maxAttempts,
      status: 'failed',
      summary: failSummary,
      ...(workspaceId ? { workspaceId } : {}),
      reportPath: report.path,
      changedFiles,
    };
  }

  private selectSkillsForWorkflow(wfReg: WorkflowRegistry, requiredNames: string[]) {
    const MAX_SKILL_CHARS = 4000;
    const all = wfReg.listSkills();
    const matched = requiredNames
      .map((name) => wfReg.getSkill(name))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));

    // Also include non-agency project-local skills (skills not starting with "agency-")
    const customSkills = all.filter(
      (s) => !s.name.startsWith('agency-') && !matched.some((m) => m.name === s.name)
    );

    return [...matched, ...customSkills].slice(0, 4).map((s) => ({
      ...s,
      instructions:
        s.instructions.length > MAX_SKILL_CHARS
          ? s.instructions.slice(0, MAX_SKILL_CHARS) + '\n...[truncated]'
          : s.instructions,
    }));
  }

  private resolveVerificationProfile(
    project: ProjectRecord,
    configChecks?: VerificationCheck[],
    includeSuggested: boolean = false
  ): VerificationProfile | undefined {
    if (configChecks && configChecks.length > 0) {
      return { name: 'project-config', checks: configChecks };
    }
    if (includeSuggested && project.profile_json) {
      try {
        const parsed = JSON.parse(project.profile_json) as Partial<ProjectProfile>;
        if (parsed.suggestedChecks && parsed.suggestedChecks.length > 0) {
          return { name: 'auto-detected', checks: parsed.suggestedChecks };
        }
      } catch {
        // Ignore invalid profile_json
      }
    }
    return undefined;
  }

  private async collectChangedList(wsMgr: WorkspaceManager, workspaceId: string): Promise<string[]> {
    const summary = await wsMgr.getChangedFiles(workspaceId);
    return [...summary.modified, ...summary.untracked];
  }

  private writeReport(
    homeDir: string,
    project: ProjectRecord,
    task: TaskRecord,
    runId: string,
    adapterName: string,
    attempts: number,
    status: 'completed' | 'failed' | 'cancelled',
    summary: string,
    workspaceId: string | undefined,
    _wsMgr: WorkspaceManager,
    checks: CheckEvidence[],
    agentOutput: string,
    changedFiles?: string[]
  ) {
    return this.reporter.writeRunReport({
      homeDir,
      project,
      task,
      runId,
      adapterName,
      attempts,
      status,
      summary,
      workspaceId,
      changedFiles,
      checks,
      agentOutput,
    });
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
