# AlaminFlow Engineering Harness (AFH)
## Master System Specification and Implementation Roadmap
Version 1.0 | November 2026

> This document is the authoritative, AI-tool-independent specification for building AFH. Treat it as the product requirements, architecture intent, implementation roadmap, development governance, and acceptance framework. It is not permission to implement everything in one pass. Build incrementally, phase by phase, with tests and gates.

## 1. Executive summary

**AFH (AlaminFlow Engineering Harness)** is a local-first, extensible, agent-driven automation system for a solo software engineer. It coordinates agents, tools, tasks, context, workflows, permissions, execution environments, verification, persistence, recovery, reporting and evaluation.

AFH is not merely an agent launcher or prompt wrapper. It is the control and reliability infrastructure surrounding agents and automation.

### Mission
Enable a solo engineer to delegate bounded engineering, research, analysis and repeatable knowledge-work tasks to agents while AFH manages task lifecycle, project context, tools, safety, execution, verification, state, recovery and evidence-based reporting.

### Primary outcomes
- Execute bounded tasks across registered projects.
- Preserve state and recover from interruption.
- Use interchangeable agent runtimes.
- Govern tools and external side effects.
- Verify work independently of agent claims.
- Preserve evidence, logs, sources and reports.
- Reuse workflows, skills, project profiles and verification profiles.
- Measure reliability, quality, cost, intervention and recovery.
- Operate locally first, without requiring cloud infrastructure.

## 2. Owner, environment and constraints

- Owner/operator: solo full-stack engineer.
- OS: Arch Linux.
- Initial runtime integration: OpenCode, subject to current compatibility research.
- Core language: TypeScript / Node.js.
- Persistence: SQLite.
- Human-readable artifacts: Markdown.
- Structured configuration/artifacts: JSON and YAML where appropriate.
- Git: primary version-control and workspace-management integration.
- Budget: free-first, local-first; external services optional.
- Research: deep research with source preservation and citation provenance.
- Hardware constraint: target workstation with approximately 16 GB RAM; avoid assumptions of heavyweight local inference or unrestricted parallelism.
- Core should not require a GPU, hosted database, Redis, Kubernetes, or cloud server.
- UI is optional and should follow a reliable CLI/core.

## 3. Product principles

1. **Repository is the system of record:** architecture, requirements, feature status, decisions, tasks, instructions and test guidance are documented in the repository.
2. **Small bounded work:** phases contain milestones; milestones contain small tasks with explicit scope, non-goals, acceptance criteria and verification.
3. **Plan before non-trivial execution:** inspect, plan, identify risk, define checks and then execute according to approval policy.
4. **Independent verification:** agents cannot certify their own work solely by assertion.
5. **Least privilege:** permission boundaries are enforced outside agent prompts.
6. **Observable execution:** task, run, tool, approval, verification and recovery events are recorded.
7. **Persistent and recoverable state:** interruption must not erase task history or silently corrupt status.
8. **Agent-agnostic core:** adapters isolate runtime-specific behavior.
9. **Workflow reuse:** workflows and skills are data/configuration or modular definitions, not hardcoded orchestration forks.
10. **Avoid premature complexity:** build only abstractions justified by current needs.
11. **Honest completion:** unverified, partial and failed work must not be reported as verified success.
12. **Human authority:** approval-required and irreversible actions remain gated unless a clearly defined, tested policy grants limited authorization.

## 4. Scope and non-goals

### In scope
- Project registry and project analysis.
- Task intake, planning, dependencies, state and task history.
- Context discovery, retrieval, assembly, budgeting and provenance.
- Agent adapters and runtime/session lifecycle.
- Tool registry and execution.
- Permissions, approval, safety and isolation.
- Workspace/worktree management.
- Verification, independent review and feedback.
- Orchestration, retry budgets, checkpoints, resume and recovery.
- Workflow and skill systems.
- Research, source preservation and citation reports.
- Memory and project knowledge.
- Event logging, observability, evaluation and benchmarks.
- CLI and optional UI.
- Documentation, testing, backups and hardening.

### Explicit non-goals for the initial system
- Training foundation models.
- Building a commercial multi-tenant SaaS.
- Building a complicated multi-agent framework before core reliability.
- Uncontrolled autonomous execution.
- A GUI before core and CLI stability.
- Implementing every MCP integration at once.
- Local LLM inference as a mandatory dependency.
- Artificial package/module proliferation.

## 5. Target architecture

### 5.1 Logical flow
User/CLI/API -> task intake -> task manager/planner -> orchestrator -> context engine and workflow -> agent adapter/runtime -> tool registry -> policy/approval engine -> execution environment -> feedback/events -> verification -> review/acceptance -> report/handoff -> persistent state and evaluation.

### 5.2 Subsystems
1. Instructions and configuration.
2. Task and planning engine.
3. Context and project intelligence engine.
4. Agent adapter and runtime.
5. Tool registry and execution.
6. Execution environment, safety and permissions.
7. Feedback, verification and independent review.
8. State, persistence, memory and knowledge.
9. Observability and evaluation.
10. Workflow and skills layer.
11. Research and external integration layer.
12. CLI and optional UI.

### 5.3 Architecture boundaries
- Core orchestration must not depend on a particular agent runtime.
- Runtime-specific functionality belongs in adapters.
- Tool execution must go through the tool registry and policy enforcement.
- Verification is a subsystem, not an agent prompt alone.
- Workflow definitions must use common orchestration, tools, state and policies.
- UI and CLI must call the same core services.
- External tools and retrieved content are untrusted inputs.
- State transitions must be enforced in code.

## 6. Instructions and configuration

Configuration layers: global, project, workflow, agent, tool, permission and user preferences.

Requirements:
- Schema validation and versioning.
- Safe defaults.
- Deterministic policy enforcement.
- Configuration migration.
- No secrets in ordinary project configuration.
- Instructions assembled selectively.
- Clear precedence rules.
- Project/agent instructions must not override security policies.
- Invalid configuration must fail safely.

## 7. Task and planning engine

Task types initially: feature, bug-fix, refactor, code-review, test, documentation, research, analysis, maintenance and general automation.

Every task should have:
- Unique ID.
- Title and description.
- Type and priority.
- Project.
- Scope and non-goals.
- Acceptance criteria.
- Constraints.
- Dependencies.
- Verification plan.
- Retry/resource budget.
- Status and timestamps.
- Parent/subtask references where needed.
- Task history and artifacts.

Task engine requirements:
- Create, inspect, update, cancel, queue and list tasks.
- Normalize requests and classify task types.
- Convert requirements to bounded plans.
- Support subtasks and dependency chains.
- Detect invalid and circular dependencies.
- Enforce state transitions.
- Persist task state.
- Allow user edits.
- Prevent uncontrolled scope expansion.

## 8. Context engine and project intelligence

Context sources:
- Root/project instructions.
- Project profile.
- Repository map.
- README and docs.
- Relevant source and tests.
- Task requirements and constraints.
- Git status, diff and history.
- Architecture decisions.
- Workflow and skill instructions.
- Relevant knowledge and task history.
- External research when needed.

Pipeline:
1. Determine task context needs.
2. Load core/project instructions.
3. Discover repository and project type.
4. Retrieve relevant files and tests.
5. Retrieve task and dependency state.
6. Retrieve relevant knowledge.
7. Deduplicate and prioritize.
8. Apply context budget.
9. Validate freshness and relevance.
10. Assemble context package.
11. Record context provenance and assembled contents/metadata.

Start with deterministic file, manifest, script, test and documentation discovery. Add semantic retrieval/embeddings only if evaluation shows a need.

Project onboarding should create or update (without destructive overwrite) a profile such as `.afh/project.json`, architecture.md, conventions.md, development.md and testing.md. Inspect existing instructions before changing them.

## 9. Agent adapters and runtime

Initial adapter: OpenCode. Confirm current supported integration mechanisms, capabilities, commands and compatibility before implementing; do not rely on stale or undocumented assumptions.

Adapter responsibilities:
- Detect and initialize runtime.
- Discover capabilities.
- Create and track sessions.
- Submit task/context.
- Continue sessions when supported.
- Cancel runs where supported.
- Retrieve output and status.
- Capture structured events/errors.
- Handle timeout, termination and cleanup.

Use a stable adapter contract with optional capabilities. Possible capabilities: streaming, session resume, structured output, native tool invocation, model selection, usage metrics, tool restrictions and cancellation. Adapter tests should run independently and against the supported integration.

## 10. Tool registry and execution

Tool categories:
- Filesystem: read, list, search, write, patch, create, move and restricted delete.
- Terminal/process: command execution, process tracking, timeout and bounded output.
- Git: status, diff, log, branch, worktree, commit and restricted restore/push.
- Testing: test, lint, typecheck, build and security checks.
- Project: repository analysis, scripts, health and dependencies.
- Research: web search, retrieval, sources and citations.
- Memory: search and approved recording.
- Data: bounded data inspection and query execution.
- Integrations: MCP and external service tools.

Every tool:
- Has a validated input schema and description.
- Declares capability and permission requirements.
- Is registered and discoverable.
- Runs through centralized policy evaluation.
- Has timeout/resource/output bounds.
- Captures result, error, duration, task/run identity and evidence.
- Has tests.
- Cannot bypass policy.

MCP and external tools are untrusted and subject to the same policies, logs, bounds and approval rules.

## 11. Security, permission and isolation

Permission classes include workspace read, search, write, approved tests/builds, Git inspection, branch/worktree creation, commit, delete, package installation, network access, secrets, system files, publishing, messaging, deployment, production data and financial/irreversible external actions.

Initial policy defaults:
- Workspace read/search: allowed within validated workspace.
- Workspace write: allowed only within configured boundary.
- Approved tests/build: allowed.
- System files and secret access: denied by default.
- Delete, package install, network, commit/push, deploy and external side effects: restricted or approval-gated according to policy.
- Irreversible external actions: explicit authorization.

Security requirements:
- Central policy engine.
- Enforcement outside agent prompts.
- Workspace/path validation.
- Process and timeout control.
- Secret exclusion and redaction.
- Network policy where feasible.
- Approval records.
- Audit events.
- Resource limits.
- Safe failure and stop behavior.
- Security tests.

Threat model: prompt injection; malicious repository instructions; hostile web content; malicious dependencies; compromised MCP; unsafe shell; secret leakage; path traversal; arbitrary file writes; subprocess spawning; data exfiltration; approval bypass; policy mutation; state corruption; unbounded execution.

Do not claim shell allowlists alone secure arbitrary shell. Isolation levels must be implemented through real OS/workspace/process controls and their limitations documented. Agent-run code must not be able to mutate policy and bypass enforcement in the same run.

## 12. Execution environments and workspaces

Workspace manager requirements:
- Register and validate project paths.
- Create isolated workspace/worktree.
- Track base commit, branch and task/run mapping.
- Detect uncommitted user changes.
- Lock workspaces as needed.
- Track status and diffs.
- Recover safely.
- Cleanup without deleting user work.
- Persist workspace records.

Prefer dedicated Git worktrees for bounded autonomous feature work where practical. Do not modify active user worktree without configured policy. Handle conflicts and uncommitted changes conservatively.

Resource limits:
- Runtime.
- Retries.
- Tool calls.
- Output.
- API/model budget.
- Processes and memory/CPU where practical.
- Browser/network where practical.
- Parallel runs.

## 13. Verification, feedback and reviewer

Verification profiles may be project-type-specific: Node, React, Next.js, Python, FastAPI, Django, Java, C++ and generic projects.

Checks:
- Static checks.
- Format.
- Lint.
- Typecheck.
- Unit, integration and E2E tests.
- Build.
- Security checks.
- Acceptance criteria.
- Diff/scope checks.
- Repository integrity.

Verification requirements:
- Task-specific plan.
- Independent execution.
- Results and evidence persisted.
- Actionable failure feedback.
- Bounded retries.
- Required checks cannot silently be skipped.
- Status distinguishes verified, partial, unverified and failed.

Reviewer checks correctness, security, regressions, scope, test quality, acceptance criteria and architectural impact against the actual diff, requirements and evidence. Findings have severity (critical/high/medium/low/informational). A reviewer must not approve solely from implementer's claims.

## 14. Orchestrator and bounded autonomous loop

Orchestrator coordinates:
- Task state.
- Planning.
- Context assembly.
- Workflow.
- Workspace.
- Agent.
- Tool/policy.
- Feedback.
- Verification.
- Review.
- Checkpoint.
- Retry.
- Recovery.
- Handoff.
- Completion.

Execution loop:
1. Validate task and dependencies.
2. Check budget and policy.
3. Assemble context.
4. Plan and obtain required approval.
5. Prepare workspace.
6. Start run/session.
7. Execute bounded work.
8. Capture events and tool calls.
9. Stop on time/call/resource/permission limits.
10. Verify.
11. If failed, classify and feed back; retry only within limits.
12. Review diff and acceptance criteria.
13. Persist evidence and final state.
14. Generate handoff/report.
15. Cleanup or preserve workspace according to policy.

Retry budgets, timeouts, stop conditions and approval requirements must be explicit. Interrupted runs must be recoverable without blindly repeating potentially side-effecting actions.

## 15. Task and run states

Task state machine should include Created, Ready, Planning, Planned, AwaitingApproval, Running, Verifying, Blocked, Paused, Completed, CompletedWithWarnings, PartiallyVerified, Failed and Cancelled, as appropriate. Exact transitions must be validated in code.

Run states should include Created, Initialized, Running, WaitingForToolApproval, WaitingForUserInput, Verifying, Paused, Completed, Failed, Cancelled and TimedOut.

A task may have multiple runs. Run history must be preserved; new runs must not overwrite prior evidence.

## 16. Persistence and data model

Use SQLite for operational state, Markdown for readable artifacts, JSON/YAML for configuration and structured artifacts, and Git for versioned project artifacts.

Candidate entities:
- projects
- tasks
- task_dependencies
- runs
- sessions
- events
- tool_calls
- approvals
- checkpoints
- verification_results
- artifacts
- memories
- decisions
- workspaces
- workflow_runs
- evaluations

Requirements:
- Schema migration/versioning.
- Transactions.
- Foreign keys.
- Data validation.
- Integrity checks.
- Backup/restore.
- Export.
- Retention/deletion controls.
- Crash recovery.
- Consistency checks across database, worktree and runtime.

Do not create every table upfront; validate data relationships as features are built.

## 17. Events and observability

Structured events should include event ID, type, timestamp, task/run/project identity and data.

Events include:
- Task created/updated/planned/approved/cancelled.
- Run/session started/stopped/failed.
- Context assembled.
- Tool requested/approved/rejected/executed/failed.
- Verification started/completed/failed.
- Retry started.
- Checkpoint created.
- Recovery started/completed.
- Workspace created/cleaned.
- Review completed.
- Task completed.

Metrics:
- Task success and acceptance rate.
- Verification pass rate.
- Retry count.
- Duration.
- Tool failure rate.
- Human intervention rate.
- Cost/usage where available.
- Regression rate.
- Scope violation rate.
- Recovery success rate.

Logs must be structured, bounded, searchable, redact secrets and preserve useful evidence.

## 18. Workflow system

Workflow schema: ID/version, purpose, inputs, task classification, context requirements, planning procedure, tools, permissions, verification, retries, stop conditions, output and handoff.

Initial workflows:
- project-analysis
- feature-development
- bug-fix
- refactoring
- code-review
- testing
- documentation
- research
- maintenance
- data-analysis
- task-planning
- project-audit

Feature workflow: normalize request -> analyze repo -> identify affected components/dependencies -> plan -> define acceptance -> policy/approval -> workspace -> implement -> verify -> feedback/retry within budget -> review -> report -> handoff/commit according to policy -> persist.

Workflow execution must use common orchestration, tools, policies, state and evidence. Avoid workflow-specific copies of the core.

## 19. Skills system

Skills provide selectively loaded procedural/domain knowledge. A skill includes metadata, purpose, trigger conditions, context, procedure, tools, constraints, output, verification and examples.

Initial skills can cover engineering, debugging, feature development, code review, testing, research, frontend, backend, data analysis and operations.

Lifecycle: create, validate, register, discover, load, execute, evaluate, version, update and disable. Skills cannot bypass policies. Keep skills modular and selectively loaded.

## 20. Research and external integrations

Research workflow:
1. Scope.
2. Research questions.
3. Search.
4. Retrieve sources.
5. Extract evidence.
6. Cross-check.
7. Identify gaps.
8. Repeat as necessary.
9. Synthesize.
10. Produce report and citations.
11. Save artifacts.

Requirements:
- Prefer primary sources.
- Preserve source URLs and access dates.
- Record query and provenance.
- Separate evidence from inference.
- Identify uncertainty and conflicting evidence.
- Avoid fabricated citations.
- Treat retrieved content as untrusted.
- Allow research depth settings.
- Produce source-backed reports.

Research artifacts should preserve task, sources, findings, report and evidence. Integrations are registered, permission-controlled, logged and testable.

## 21. Memory and project knowledge

Keep operational state, project knowledge and long-term reusable memory conceptually separate.

Memory requirements:
- Approved creation.
- Provenance.
- Relevance.
- Retrieval.
- Correction.
- Deletion.
- Export.
- Retention.
- Project decisions and conventions.

Memory must not become an unbounded transcript dump or bypass policies. Start with structured records and Markdown; add semantic/vector retrieval only if evaluations demonstrate value.

## 22. CLI and optional UI

CLI first. Candidate command surface (implement progressively):
- `afh init`
- `afh project add|list|analyze|show`
- `afh task create|list|show|update|cancel`
- `afh plan`
- `afh run`
- `afh resume|pause|stop`
- `afh verify`
- `afh review`
- `afh workflow list|run`
- `afh logs`
- `afh runs`
- `afh status`
- `afh handoff`
- `afh memory search|list`
- `afh config`
- `afh doctor`
- `afh eval`
- `afh report`

CLI requirements: consistent help, errors, exit codes, structured output, interactive/non-interactive operation, progress, cancellation, approval, IDs and tests. Do not expose commands before functionality exists.

Optional UI later: tasks, projects, runs, live events, approval queue, logs, verification, workspace, metrics, workflows, skills and configuration. UI must use same core services/API and not duplicate orchestration.

## 23. Configuration

Configuration layers: global, project, workflow, agent, tool, permission and user preference.

Illustrative defaults (validate and refine during M0):
- Local mode.
- OpenCode default adapter.
- Max retries: 3.
- Run time limit: configurable, initially 45 minutes.
- Tool-call limit: configurable.
- Workspace mode: worktree for autonomous feature work.
- Verification: tests/build/diff review according to project profile.
- Workspace read/write and approved checks: policy-defined.
- Commit and external side effects: approval by default.
- Structured logs.
- Memory enabled, subject to user controls.
- Research source preservation and citations.

## 24. Reports and completion contract

A task is not complete merely because the agent claims success.

Verified completion requires:
- Scope respected.
- Acceptance criteria satisfied or explicitly qualified.
- Required checks pass.
- Required review completed.
- Evidence saved.
- Workspace acceptable.
- No unresolved critical issue.
- Report generated.

Possible statuses: completed, completed_with_warnings, partially_verified, blocked, failed, cancelled. Exact vocabulary and transitions must be centralized.

Every run report includes task/run/project IDs, summary, changes, files, criteria and evidence, checks and evidence, review findings/resolution, retry count, duration, usage/cost if available, unresolved issues, workspace state, next actions and final status.

## 25. Testing strategy

Testing layers:
- Unit: schemas, functions, state transitions, policy.
- Integration: database, adapter, tool, workflow.
- System: orchestrator, context, verification, state.
- E2E: real project task execution.
- Security: boundaries, injection, isolation.
- Recovery: interruptions, failures, state restoration.
- Regression: previously successful benchmarks.
- Evaluation: quality, reliability and performance.

Every new subsystem must include appropriate unit, integration, error, invalid-input, permission and state-consistency tests.

Benchmark projects:
A. Small Node.js project.
B. Full-stack React/API/database project.
C. Research task with sources and evidence.

Repeatable benchmark tasks:
- Implement a small feature.
- Fix a bug.
- Add tests.
- Refactor.
- Detect regression.
- Recover failed task.
- Resume interrupted task.
- Handle denied operation.
- Conduct source-backed research.
- Produce project analysis.

## 26. Failure handling and recovery

Failure categories: agent, runtime, tool, verification, context, permission, network, timeout, workspace, database, integration and recovery.

On failure:
1. Classify.
2. Record event.
3. Capture evidence.
4. Preserve state.
5. Assess safe recovery.
6. Retry only within policy/budget.
7. Escalate if needed.
8. Avoid destructive recovery.
9. Report clearly.

Recovery targets: run, session, task, workspace, database, checkpoint, agent restart, failed tool and verification rerun. Checkpoints alone are not proof of recovery; recovery must be tested.

## 27. Documentation and repository governance

Required docs:
- README and PRD.
- Architecture overview/components/data flow/interfaces/lifecycle.
- Roadmap and feature list.
- Development setup, conventions, testing, debugging.
- Security threat model, permissions and isolation.
- Workflow and skill documentation.
- ADRs.
- Evaluation and operations.
- Backup, recovery and troubleshooting.

Maintain:
- Feature list with IDs, phase, priority, status, dependencies, acceptance and tests.
- ADRs for material architecture decisions.
- Phase gates.
- Documentation updates alongside implementation.

Feature statuses: planned, ready, in_progress, blocked, completed, deferred.

Change management: identify issue -> describe current design -> alternatives -> impact -> ADR -> implement -> test -> update docs.

## 28. Mandatory development protocol for AI coding tools

Any AI tool implementing AFH must:

1. Read root instructions, README, current architecture, roadmap, feature list, current phase, relevant ADRs, task state and tests before coding.
2. Treat repository documents and current verified state as the source of truth; resolve conflicts explicitly.
3. Work on bounded tasks, not entire phases.
4. Include goal, scope, non-goals, requirements, dependencies, risks, acceptance criteria and verification plan for non-trivial tasks.
5. Inspect before planning; plan before implementation.
6. Implement small, focused changes; avoid unrelated refactoring and unneeded dependencies.
7. Run relevant tests/checks, inspect diff, verify acceptance and capture evidence.
8. Update task state, docs, decisions and checkpoints at meaningful milestones.
9. Never claim a test/check ran unless it actually ran; never fabricate citations or results.
10. Stop when unsafe, ambiguous, blocked, over budget or requiring approval.
11. Handoff with changes, verification, evidence, blockers, next steps and status.
12. Do not advance a phase until its gate is satisfied or deferrals are documented.
13. Avoid over-engineering and keep the system maintainable.
14. Do not use conversation memory as a substitute for repository state.
15. Protect user changes and preserve existing data.

## 29. Phase-by-phase roadmap and gates

### Phase 0 — Requirements, architecture and bootstrap
Tasks: repository, PRD, architecture boundaries, requirements, feature list, security principles, ADR system, development setup, test strategy, acceptance gates.
Deliverables: initial docs, architecture, roadmap, threat model, conventions.
Gate: requirements and architecture approved; critical decisions resolved; development plan ready.

### Phase 1 — Core foundation
Tasks: Node/TypeScript, package manager, TS, lint/format, tests, CI, logging, error handling, environment validation, CLI bootstrap, SQLite connection and migration system.
Gate: builds/tests/CI pass; CLI starts; DB initializes; config and logs work.

### Phase 2 — Data models and persistence
Tasks: typed schemas, repositories, migrations, tasks/projects/runs/sessions/events/tool calls/approvals/checkpoints/workspaces/artifacts/verification, transactions and validation.
Gate: CRUD, restart persistence, transactions, migrations and integrity tests pass.

### Phase 3 — Task management and lifecycle
Tasks: intake, create/update/list/show/cancel, task types, priorities, status transitions, dependencies, parent/subtasks, criteria, history.
Gate: persisted tasks; valid transitions; dependency validation; tests.

### Phase 4 — Project registry and context engine
Tasks: register projects, path validation, repo analysis, language/framework/manifests/scripts/tests/docs discovery, project map, instructions, targeted context retrieval, budget and provenance.
Gate: analysis and relevant context retrieval are bounded, tested and documented.

### Phase 5 — Agent adapter and execution
Tasks: stable adapter contract, capability discovery, current OpenCode integration research, initialization, sessions, task submission, output, status, cancellation, error handling and tests.
Gate: adapter can detect runtime, execute bounded task, capture output/errors, track session and pass integration tests.

### Phase 6 — Tool registry and execution
Tasks: schemas, registration, discovery, input validation, permissions, execution, bounds, errors, logs; initial filesystem, Git, terminal and test tools.
Gate: tools are schema-valid, policy-controlled, bounded, logged and tested.

### Phase 7 — Permissions, safety and isolation
Tasks: policy engine, approval flow, workspace/path boundaries, command/process control, secret handling, network controls where practical, audit events and threat tests.
Gate: denied/approval-required actions are enforced; boundaries tested; security review completed.

### Phase 8 — Verification and feedback
Tasks: profiles, discovery, checks, parsing, acceptance criteria, evidence, failure classification, actionable feedback and bounded retries.
Gate: results/evidence persist; checks cannot silently skip; tests pass.

### Phase 9 — Orchestration and autonomous loop
Tasks: run lifecycle, context, workflow coordination, agent/tool execution, feedback, verification, retry, checkpoint, stop, resume, recovery, completion and handoff.
Gate: end-to-end bounded task succeeds; failed task feedback works; interruption/recovery validated; state and evidence persist.

### Phase 10 — Workflow and skills
Tasks: schemas, registry, discovery, validation, execution, versioning and tests. Initial workflows: analysis, feature, bug fix, refactor, review, test, documentation.
Gate: workflows execute through common core and policies; state persists; skills load selectively; tests pass.

### Phase 11 — Git/workspaces and recovery
Tasks: worktrees, base commits, locks, diff tracking, user-change detection, recovery and cleanup.
Gate: worktrees safely managed, user changes protected, recovery and cleanup tested.

### Phase 12 — Research and external integrations
Tasks: research workflow, search/retrieval adapters, source manager, evidence, reports, MCP/integration registry, policy and logs.
Gate: source-backed research artifacts; integrations controlled, observable and tested.

### Phase 13 — Memory and knowledge
Tasks: memory schema, creation/retrieval, relevance, provenance, approval, correction, deletion, export, project knowledge and decision records.
Gate: memory retrieval and lifecycle tested; memory cannot bypass policy.

### Phase 14 — Observability and evaluation
Tasks: events, logs, metrics, cost/usage, repeatable benchmark suite, regression tracking, intervention and recovery evaluations.
Gate: repeatable evaluations and persisted reports; metrics and failure analysis available.

### Phase 15 — CLI and usability
Tasks: progressive command coverage, interactive/non-interactive, approvals, status, logs, reports, doctor, export, documentation.
Gate: core features accessible, errors/exit codes consistent, CLI tests and docs pass.

### Phase 16 — Optional UI
Tasks: dashboard, task/run/project views, events, approvals, verification, logs, workspaces, metrics and workflows using same core APIs.
Gate: UI integration/security/sync tests; must not duplicate orchestration.

### Phase 17 — Hardening
Tasks: regression, security, performance/resource, recovery, failure injection, backups/restore, migration, dependency and documentation audits, compatibility review.
Gate: critical issues resolved; core workflows stable; recovery and security controls verified; release report produced.

## 30. Release strategy

### Release A — Core engineering harness
Phases 0–9. Target: reliable bounded tasks, persistent state, context, OpenCode adapter, tools, policy, verification, orchestration and recovery.

### Release B — Workflow harness
Phases 10–12. Target: reusable workflows, skills, workspaces, research and integrations.

### Release C — Intelligent automation harness
Phases 13–17. Target: memory, evaluations, complete CLI, optional UI and mature hardening.

These are milestone groupings, not promises of fixed dates. Prioritize reliability and gate evidence.

## 31. Definition of mature daily-use harness

AFH should be able to register a full-stack project; analyze its structure; retrieve context; create bounded tasks and plans; run them through an agent; use controlled tools; preserve state; resume interrupted tasks; execute tests and build checks; inspect diff; detect scope drift; retry within budget; review; record evidence; generate reports; and enforce permissions.

Maturity checklist:
- Project registry and analysis.
- Context retrieval and provenance.
- Task lifecycle and dependencies.
- Agent adapters.
- Tool registry.
- Permission/approval system.
- Workspace isolation.
- Independent verification.
- Retry and stop controls.
- Checkpoint and recovery.
- Workflows and skills.
- Research sources and reports.
- Memory and project knowledge.
- Observability and metrics.
- Repeatable benchmarks.
- CLI.
- Backup/restore.
- Security review.
- Documentation.

## 32. Initial implementation instruction

Do not implement all phases at once. Begin with **Phase 0 only**.

For Phase 0:
1. Read and critically evaluate this specification.
2. Identify inconsistencies, risks, missing decisions and overly ambitious elements.
3. Propose a concise ADR backlog and Phase 0 task list.
4. Establish repository documentation and feature tracking.
5. Create a Phase 0 verification gate.
6. Wait for approval if the user's policy requires it.
7. Do not start Phase 1 until Phase 0 is accepted.

For all later phases, implement one bounded task at a time, keep repository state updated, run tests and provide evidence-based handoffs.

---

## Appendix A — Illustrative completion report

Task ID:
Run ID:
Project:
Status:

Summary:

Changes:
- ...

Acceptance criteria:
- Criterion: status and evidence.

Verification:
- Check: result and evidence.

Review findings:
- Severity, finding, resolution.

Retries:
Duration:
Usage/cost (if available):
Unresolved issues:
Workspace status:
Next actions:
Final status:

## Appendix B — Illustrative task contract

Task ID:
Title:
Type:
Project:
Priority:
Goal:
Scope:
Non-goals:
Requirements:
Acceptance criteria:
Dependencies:
Constraints:
Verification plan:
Retry/resource budget:
Approval requirements:
Status:
Artifacts:
Created/updated timestamps:

## Appendix C — Key design principles for implementation agents

- Keep core small and modular.
- Build only what the current milestone needs.
- Prefer typed, validated interfaces.
- Centralize state transitions and policy.
- Use real verification.
- Preserve evidence.
- Treat external content as untrusted.
- Protect user data and changes.
- Avoid undocumented runtime behavior.
- Keep adapters replaceable.
- Keep workflows on shared infrastructure.
- Document material decisions.
- Stop on unsafe or ambiguous work.
- Report honestly.
