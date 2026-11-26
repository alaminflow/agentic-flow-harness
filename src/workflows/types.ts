import type { TaskType } from '../db/types.js';
import type { VerificationProfile } from '../verification/verifier.js';

export interface SkillDefinition {
  name: string;
  description: string;
  instructions: string;
}

export interface WorkflowDefinition {
  name: string;
  version: string;
  taskType: TaskType;
  description: string;
  requiredSkills: string[];
  defaultVerification?: VerificationProfile;
}
