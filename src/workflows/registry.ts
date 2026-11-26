import type { AgentAdapter } from '../adapters/types.js';
import type { Orchestrator, OrchestrateResult } from '../core/orchestrator.js';
import type { SkillDefinition, WorkflowDefinition } from './types.js';

export class WorkflowRegistry {
  private readonly workflows = new Map<string, WorkflowDefinition>();
  private readonly skills = new Map<string, SkillDefinition>();

  registerSkill(skill: SkillDefinition): void {
    this.skills.set(skill.name, skill);
  }

  getSkill(name: string): SkillDefinition | undefined {
    return this.skills.get(name);
  }

  listSkills(): SkillDefinition[] {
    return [...this.skills.values()];
  }

  registerWorkflow(workflow: WorkflowDefinition): void {
    if (!workflow.name || !workflow.version) {
      throw new Error('Workflow must have a name and version.');
    }
    this.workflows.set(workflow.name, workflow);
  }

  getWorkflow(name: string): WorkflowDefinition | undefined {
    return this.workflows.get(name);
  }

  listWorkflows(): WorkflowDefinition[] {
    return [...this.workflows.values()];
  }

  async executeWorkflow(
    workflowName: string,
    taskId: string,
    adapter: AgentAdapter,
    orchestrator: Orchestrator
  ): Promise<OrchestrateResult> {
    const workflow = this.workflows.get(workflowName);
    if (!workflow) {
      throw new Error(`Unknown workflow: ${workflowName}`);
    }

    return orchestrator.runTask({
      taskId,
      adapter,
      verificationProfile: workflow.defaultVerification,
    });
  }
}

export function registerDefaultWorkflows(registry: WorkflowRegistry): void {
  const defaults: WorkflowDefinition[] = [
    { name: 'analysis', version: '1.0.0', taskType: 'analysis', description: 'Analyze codebase or issue', requiredSkills: [] },
    { name: 'feature', version: '1.0.0', taskType: 'feature', description: 'Implement a bounded feature', requiredSkills: [] },
    { name: 'bug-fix', version: '1.0.0', taskType: 'bug-fix', description: 'Diagnose and fix a bug', requiredSkills: [] },
    { name: 'refactor', version: '1.0.0', taskType: 'refactor', description: 'Refactor existing code', requiredSkills: [] },
    { name: 'review', version: '1.0.0', taskType: 'code-review', description: 'Review code changes', requiredSkills: [] },
    { name: 'test', version: '1.0.0', taskType: 'test', description: 'Write and run tests', requiredSkills: [] },
    { name: 'documentation', version: '1.0.0', taskType: 'documentation', description: 'Update documentation', requiredSkills: [] },
  ];
  for (const wf of defaults) {
    registry.registerWorkflow(wf);
  }
}
