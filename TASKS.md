# AFH — Implementation Task List

> Living progress tracker for **AlaminFlow Engineering Harness (AFH)** following [AFH_Master_System_Specification.md](./AFH_Master_System_Specification.md).
> Legend: `[x]` Complete | `[-]` In Progress | `[ ]` Pending

---

## Phase 0 — Requirements, architecture and bootstrap
- [x] Initialize git repository
- [x] Create `.gitignore`
- [x] Create `TASKS.md` progress tracker
- [x] Create initial architecture & ADR baseline (`docs/architecture.md`, `docs/adr/0001-core-stack.md`)
- [x] Initial git commit for Phase 0 baseline

## Phase 1 — Core foundation
- [x] Initialize `package.json` (TypeScript, ESM, Node >= 22, scripts)
- [x] Configure `tsconfig.json` (strict mode, NodeNext/ESNext)
- [x] Set up test runner (Node native `node:test`)
- [x] Implement structured logger (`src/core/logger.ts`)
- [x] Implement environment & config validation (`src/core/config.ts`)
- [x] Implement SQLite connection & migration runner (`src/db/connection.ts`, `src/db/migrator.ts`)
- [x] Bootstrap CLI entrypoint (`src/cli/index.ts`)
- [x] Verify Phase 1 gate (build, tests, CLI starts, DB initializes, config & logs work)

## Phase 2 — Data models and persistence
- [x] Typed schemas & repositories (`src/db/types.ts`, `src/db/repositories.ts`)
- [x] SQLite migration `002_core_tables` (`projects`, `tasks`, `runs`, `sessions`, `events`, `tool_calls`, `approvals`, `checkpoints`, `workspaces`, `artifacts`, `verifications`)
- [x] Transactions (`withTransaction`), migrations, and integrity tests (`test/phase2.test.ts`)

## Phase 3 — Task management and lifecycle
- [x] SQLite migration `003_task_dependencies` (`task_dependencies` table)
- [x] `TaskEngine` with status transition state machine, dependency cycle detection, and event history (`src/core/task-engine.ts`)
- [x] Phase 3 tests (`test/phase3.test.ts`) and `README.md`

## Phase 4 — Project registry and context engine
- [x] `ProjectRegistry` with path validation & repository analyzer (`src/core/project-registry.ts`)
- [x] Bounded `ContextEngine` with provenance & byte/file budgets (`src/core/context-engine.ts`)
- [x] Phase 4 tests (`test/phase4.test.ts`)

## Phase 5 — Agent adapter and execution
- [x] Stable `AgentAdapter` contract (`src/adapters/types.ts`)
- [x] `OpenCodeAdapter` with runtime detection, bounded execution & cancellation (`src/adapters/opencode-adapter.ts`)
- [x] `MockAgentAdapter` for deterministic offline testing (`src/adapters/mock-adapter.ts`)
- [x] Phase 5 tests (`test/phase5.test.ts`)

## Phase 6 — Tool registry and execution
- [x] `ToolRegistry` with schema validation & SQLite `tool_calls` logging (`src/tools/registry.ts`, `src/tools/types.ts`)
- [x] Builtin bounded tools: `fs.read_file`, `git.status`, `terminal.exec` (`src/tools/builtin-tools.ts`)
- [x] Phase 6 tests (`test/phase6.test.ts`)

## Phase 7 — Permissions, safety and isolation
- [x] `PolicyEngine` with `allow` / `require_approval` / `deny` rules & SQLite `approvals` persistence (`src/policy/policy-engine.ts`)
- [x] `ToolRegistry` policy enforcement integration (`src/tools/registry.ts`)
- [x] Phase 7 security & threat tests (`test/phase7.test.ts`)

## Phase 8 — Verification and feedback
- [-] Profiles, checks, parsing, acceptance criteria, evidence, failure classification, bounded retries

## Phase 9 — Orchestration and autonomous loop
- [ ] Run lifecycle, context, workflow coordination, agent/tool execution, retry, checkpoint, resume, recovery

## Phases 10–17 (Post-Release A)
- [x] Phase 10 — Workflow and skills (`src/workflows/types.ts`, `src/workflows/registry.ts`, `test/phase10.test.ts`)
- [x] Phase 11 — Git/workspaces and recovery (`src/core/workspace-manager.ts`, `test/phase11.test.ts`)
- [x] Phase 12 — Research and external integrations (`src/research/source-manager.ts`, `test/phase12.test.ts`)
- [x] Phase 13 — Memory and knowledge (`004_memory_entries`, `src/core/memory-store.ts`, `test/phase13.test.ts`)
- [x] Phase 14 — Observability and evaluation (`src/core/metrics.ts`, `test/phase14.test.ts`)
- [x] Phase 15 — CLI and usability (`src/cli/index.ts`, `test/phase15.test.ts`)
- [x] Phase 16 — Optional UI (`src/ui/server.ts`, `test/phase16.test.ts`)
- [x] Phase 17 — Hardening (`test/phase17.test.ts` — failure injection, retry exhaustion, SQLite backup/restore)
