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
    {
      name: 'analysis',
      version: '1.0.0',
      taskType: 'analysis',
      description: 'Analyze codebase or issue',
      requiredSkills: ['agency-codebase-onboarding-engineer', 'agency-software-architect'],
    },
    {
      name: 'feature',
      version: '1.0.0',
      taskType: 'feature',
      description: 'Implement a bounded feature',
      requiredSkills: [
        'modern-web-guidance',
        'agency-backend-architect',
        'agency-frontend-developer',
        'unslop',
      ],
    },
    {
      name: 'bug-fix',
      version: '1.0.0',
      taskType: 'bug-fix',
      description: 'Diagnose and fix a bug',
      requiredSkills: ['systematic-debugging', 'agency-code-reviewer', 'auto-test-writer'],
    },
    {
      name: 'refactor',
      version: '1.0.0',
      taskType: 'refactor',
      description: 'Refactor existing code',
      requiredSkills: ['agency-software-architect', 'agency-code-reviewer'],
    },
    {
      name: 'review',
      version: '1.0.0',
      taskType: 'code-review',
      description: 'Review code changes',
      requiredSkills: ['agency-code-reviewer', 'agency-application-security-engineer'],
    },
    {
      name: 'test',
      version: '1.0.0',
      taskType: 'test',
      description: 'Write and run tests',
      requiredSkills: ['auto-test-writer', 'agency-api-tester'],
    },
    {
      name: 'documentation',
      version: '1.0.0',
      taskType: 'documentation',
      description: 'Update documentation',
      requiredSkills: ['agency-codebase-onboarding-engineer'],
    },
    {
      name: 'devops',
      version: '1.0.0',
      taskType: 'devops',
      description: 'Configure CI/CD pipelines, Docker containers, and cloud infrastructure',
      requiredSkills: [
        'agency-devops-automator',
        'agency-cloud-security-architect',
        'agency-software-architect',
      ],
    },
    {
      name: 'deployment',
      version: '1.0.0',
      taskType: 'deployment',
      description: 'Deploy application to cloud environments with env config and rollback safety',
      requiredSkills: ['agency-devops-automator', 'agency-cloud-security-architect'],
    },
    {
      name: 'post-deployment',
      version: '1.0.0',
      taskType: 'post-deployment',
      description: 'Run post-deploy smoke tests, health checks, monitoring, and verification',
      requiredSkills: [
        'agency-devops-automator',
        'agency-api-tester',
        'agency-application-security-engineer',
      ],
    },
  ];
  for (const wf of defaults) {
    registry.registerWorkflow(wf);
  }
}
