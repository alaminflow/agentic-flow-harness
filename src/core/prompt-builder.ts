import type { ProjectRecord, TaskRecord } from '../db/types.js';
import type { MemoryEntry } from './memory-store.js';
import { formatContextForPrompt, type ContextBundle } from './context-engine.js';
import type { SkillDefinition, WorkflowDefinition } from '../workflows/types.js';

export interface PromptBuildInput {
  project: ProjectRecord;
  task: TaskRecord;
  context: ContextBundle;
  memories?: MemoryEntry[];
  workflow?: WorkflowDefinition;
  skills?: SkillDefinition[];
  mcpServers?: Array<{ name: string; description?: string }>;
  repoInstructions?: string;
  previousFeedback?: string;
}

/** Assembles a bounded, provenance-rich execution prompt for the agent runtime. */
export function buildExecutionPrompt(input: PromptBuildInput): string {
  const sections: string[] = [];

  sections.push(
    `# Task: ${input.task.title}\nType: ${input.task.type}\nDescription:\n${input.task.description}`
  );

  if (input.task.scope) {
    sections.push(`## Scope\n${input.task.scope}`);
  }
  if (input.task.non_goals) {
    sections.push(`## Non-Goals (Do Not Touch)\n${input.task.non_goals}`);
  }
  if (input.task.acceptance_criteria) {
    sections.push(`## Acceptance Criteria\n${input.task.acceptance_criteria}`);
  }
  if (input.task.constraints) {
    sections.push(`## Constraints\n${input.task.constraints}`);
  }

  if (input.project.profile_json) {
    sections.push(`## Project Profile (${input.project.name})\n${input.project.profile_json}`);
  }

  if (input.repoInstructions) {
    sections.push(`## Repository Instructions (AGENTS.md / CLAUDE.md)\n${input.repoInstructions}`);
  }

  if (input.workflow) {
    sections.push(
      `## Active Workflow: ${input.workflow.name} (v${input.workflow.version})\n${input.workflow.description}`
    );
  }

  if (input.skills && input.skills.length > 0) {
    const skillText = input.skills
      .map((s) => `### Skill: ${s.name}\n${s.instructions}`)
      .join('\n\n');
    sections.push(`## Skills & Instructions\n${skillText}`);
  }

  if (input.mcpServers && input.mcpServers.length > 0) {
    const mcpText = input.mcpServers
      .map((m) => `- **${m.name}**${m.description ? `: ${m.description}` : ''}`)
      .join('\n');
    sections.push(`## Available MCP Servers\n${mcpText}`);
  }

  const approvedMemories = (input.memories ?? []).filter((m) => m.approved === 1);
  if (approvedMemories.length > 0) {
    const memLines = approvedMemories
      .map((m) => `- [${m.kind}] ${m.content} (source: ${m.provenance})`)
      .join('\n');
    sections.push(`## Approved Project Knowledge & Conventions\n${memLines}`);
  }

  const contextText = formatContextForPrompt(input.context);
  if (contextText) {
    sections.push(`## Repository Context (${input.context.totalBytes} bytes)\n${contextText}`);
  }

  if (input.previousFeedback) {
    sections.push(
      `## Previous Attempt Failed — Fix These Issues\n${input.previousFeedback}`
    );
  }

  return sections.join('\n\n');
}
