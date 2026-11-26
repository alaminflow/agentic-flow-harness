import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createRepositories } from '../db/repositories.js';
import type { ApprovalRecord } from '../db/types.js';
import type { ToolRiskLevel } from '../tools/types.js';

export type PolicyDecision = 'allow' | 'require_approval' | 'deny';

export interface PolicyEvaluation {
  decision: PolicyDecision;
  reason: string;
}

const DANGEROUS_COMMANDS = new Set([
  'rm',
  'mkfs',
  'dd',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
]);

export class PolicyEngine {
  private readonly repos;

  constructor(private readonly db?: DatabaseSync) {
    this.repos = db ? createRepositories(db) : undefined;
  }

  evaluate(
    toolName: string,
    riskLevel: ToolRiskLevel,
    input: unknown
  ): PolicyEvaluation {
    if (riskLevel === 'exec' && input && typeof input === 'object') {
      const cmd = String((input as Record<string, unknown>).command ?? '').trim();
      const baseCmd = cmd.split('/').pop() ?? cmd;
      if (DANGEROUS_COMMANDS.has(baseCmd)) {
        return {
          decision: 'deny',
          reason: `Command "${baseCmd}" is blocked by safety policy.`,
        };
      }
    }

    if (riskLevel === 'read') {
      return { decision: 'allow', reason: 'Read-only tool allowed by default.' };
    }

    return {
      decision: 'require_approval',
      reason: `Tool "${toolName}" (${riskLevel}) requires explicit approval.`,
    };
  }

  requestApproval(
    runId: string,
    actionSummary: string,
    toolCallId?: string
  ): ApprovalRecord {
    if (!this.db || !this.repos) {
      throw new Error('Database is required to persist approvals.');
    }
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO approvals (id, run_id, tool_call_id, action_summary, status)
         VALUES (?, ?, ?, ?, 'pending')`
      )
      .run(id, runId, toolCallId ?? null, actionSummary);

    this.repos.events.append(
      'policy.approval_requested',
      { approvalId: id, actionSummary },
      { runId }
    );

    return this.db
      .prepare('SELECT * FROM approvals WHERE id = ?')
      .get(id) as unknown as ApprovalRecord;
  }

  decideApproval(
    approvalId: string,
    decision: 'approved' | 'denied',
    decidedBy: string = 'user'
  ): ApprovalRecord {
    if (!this.db || !this.repos) {
      throw new Error('Database is required to decide approvals.');
    }
    this.db
      .prepare(
        `UPDATE approvals
         SET status = ?, decided_by = ?, decided_at = datetime('now')
         WHERE id = ?`
      )
      .run(decision, decidedBy, approvalId);

    const record = this.db
      .prepare('SELECT * FROM approvals WHERE id = ?')
      .get(approvalId) as unknown as ApprovalRecord | undefined;

    if (!record) {
      throw new Error(`Approval "${approvalId}" not found.`);
    }

    this.repos.events.append(
      'policy.approval_decided',
      { approvalId, decision, decidedBy },
      { runId: record.run_id }
    );

    return record;
  }

  isApproved(approvalId: string): boolean {
    if (!this.db) return false;
    const row = this.db
      .prepare('SELECT status FROM approvals WHERE id = ?')
      .get(approvalId) as { status: string } | undefined;
    return row?.status === 'approved';
  }
}
