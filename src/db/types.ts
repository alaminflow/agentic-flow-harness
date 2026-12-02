export type TaskType =
  | 'feature'
  | 'bug-fix'
  | 'refactor'
  | 'code-review'
  | 'test'
  | 'documentation'
  | 'research'
  | 'analysis'
  | 'maintenance'
  | 'devops'
  | 'deployment'
  | 'post-deployment'
  | 'general';

export const ALL_TASK_TYPES: ReadonlySet<TaskType> = new Set<TaskType>([
  'feature',
  'bug-fix',
  'refactor',
  'code-review',
  'test',
  'documentation',
  'research',
  'analysis',
  'maintenance',
  'devops',
  'deployment',
  'post-deployment',
  'general',
]);

export type TaskStatus =
  | 'pending'
  | 'planned'
  | 'running'
  | 'blocked'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type RunStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ProjectRecord {
  id: string;
  name: string;
  root_path: string;
  description: string | null;
  profile_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface TaskRecord {
  id: string;
  project_id: string;
  parent_task_id: string | null;
  title: string;
  description: string;
  type: TaskType;
  priority: number;
  status: TaskStatus;
  scope: string | null;
  non_goals: string | null;
  acceptance_criteria: string | null;
  constraints: string | null;
  retry_budget: number;
  created_at: string;
  updated_at: string;
}

export interface RunRecord {
  id: string;
  task_id: string;
  status: RunStatus;
  attempt: number;
  adapter_name: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
  requires_force_land?: number;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  cost_usd?: number | null;
  created_at: string;
}

export interface SessionRecord {
  id: string;
  run_id: string;
  runtime_name: string;
  external_session_id: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface EventRecord {
  id: number;
  task_id: string | null;
  run_id: string | null;
  event_type: string;
  payload_json: string;
  created_at: string;
}

export interface ToolCallRecord {
  id: string;
  run_id: string;
  tool_name: string;
  input_json: string;
  output_json: string | null;
  status: 'pending' | 'approved' | 'denied' | 'completed' | 'failed';
  duration_ms: number | null;
  created_at: string;
}

export interface ApprovalRecord {
  id: string;
  run_id: string;
  tool_call_id: string | null;
  action_summary: string;
  status: 'pending' | 'approved' | 'denied';
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface CheckpointRecord {
  id: string;
  run_id: string;
  step_name: string;
  state_json: string;
  created_at: string;
}

export interface WorkspaceRecord {
  id: string;
  project_id: string;
  run_id: string | null;
  path: string;
  branch_name: string | null;
  base_commit: string | null;
  status: 'active' | 'cleaned' | 'orphaned';
  land_commit_sha?: string | null;
  created_at: string;
}

export interface ArtifactRecord {
  id: string;
  task_id: string;
  run_id: string | null;
  kind: string;
  path: string;
  metadata_json: string | null;
  created_at: string;
}

export interface VerificationRecord {
  id: string;
  task_id: string;
  run_id: string;
  profile_name: string;
  status: 'passed' | 'failed' | 'error';
  summary: string;
  evidence_json: string;
  created_at: string;
}
