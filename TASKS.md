# AFH — Implementation Task List

> Living progress tracker for **AlaminFlow Engineering Harness (AFH)** following [AFH_Master_System_Specification.md](./AFH_Master_System_Specification.md).
> Legend: `[x]` Complete | `[-]` In Progress | `[ ]` Pending

---

## Core Foundation (Phases 0–17)
- [x] Phase 0 — Git bootstrap, `TASKS.md`, architecture & ADR baseline
- [x] Phase 1 — TypeScript/Node.js setup, logger, config, SQLite migrator, CLI skeleton
- [x] Phase 2 — Typed schemas, SQLite core tables (`002_core_tables`), transactions & repositories
- [x] Phase 3 — Task lifecycle state machine, dependencies (`003_task_dependencies`) & cycle detection
- [x] Phase 4 — Project registry, repo analyzer & bounded context engine
- [x] Phase 5 — `AgentAdapter` contract, `OpenCodeAdapter` & `MockAgentAdapter`
- [x] Phase 6 — `ToolRegistry` & builtin bounded tools (`fs.read_file`, `git.status`, `terminal.exec`)
- [x] Phase 7 — `PolicyEngine` (`allow` / `require_approval` / `deny`) & SQLite approvals
- [x] Phase 8 — Independent `Verifier`, failure classification & SQLite evidence
- [x] Phase 9 — `Orchestrator` with bounded feedback retries & checkpoints
- [x] Phase 10 — `WorkflowRegistry` & skills layer
- [x] Phase 11 — `WorkspaceManager` for isolated git worktrees
- [x] Phase 12 — `SourceManager` for citation-backed research artifacts
- [x] Phase 13 — `MemoryStore` (`004_memory_entries`)
- [x] Phase 14 — `MetricsCollector` observability metrics
- [x] Phase 15 — CLI subcommands
- [x] Phase 16 — Local HTTP UI server (`127.0.0.1`)
- [x] Phase 17 — Hardening & SQLite backup/restore verification

## Daily-Driver Completion Milestones (M1–M11)
- [x] **M1** — Layered config (`~/.afh/config.json` + `.afh/config.json` + env), secret redaction, full-stack repo profiling & `initProject`
- [x] **M2** — Production adapters (`OpenCodeAdapter` via `@opencode-ai/sdk/v2` + CLI fallback, `ClaudeCodeAdapter`, `AntigravityAdapter`), `AdapterRegistry` & `SessionRepository`
- [x] **M3** — Prompt assembly (`buildExecutionPrompt`), git-aware `ContextEngine`, approved memory injection & disk skill loader
- [x] **M4** — Git worktree diff/land/cleanup, dirty-repo protection & `PolicyEngine` `autoAllowCommands` / pending approvals
- [x] **M5** — `Orchestrator` v2 (`planTask`, worktree-isolated `runTask`, `resumeRun`, `stopRun`, `RunReporter` Markdown artifacts)
- [x] **M6** — Complete daily-driver `afh` CLI (`init`, `project`, `task`, `plan`, `run`, `quick`, `resume`, `stop`, `verify`, `diff`, `land`, `discard`, `approve`, `memory`, `workflow`, `logs`, `report`, `status`, `doctor`, `ui`)
- [x] **M7** — Local Web Dashboard (`src/ui/dashboard.ts`, `src/ui/server.ts`) with tasks, runs inspector, and approval queue
- [x] **M8** — Full-stack CLI E2E benchmark (`test/m8-e2e-fullstack.test.ts`), global `npm link`, and complete documentation
- [x] **M9** — Spec intake (`afh intake <spec-file>`) decomposing Markdown specs into dependency-ordered SQLite tasks
- [x] **M10** — MCP registry, template sync (`afh mcp`), and prompt injection
- [x] **M11** — Autonomous queue runner (`afh next`, `afh auto --parallel N` continuous DAG pool)

## Hardening & Revalidation (v0.2.0 – v0.2.1)
- [x] **v0.2.0 (T1–T14)** — Crash-safe runs & cross-platform PID reconciliation, atomic `cherry-pick` landing + `afh undo`, scoped env & read-only `--review` gate, tamper detection, verifier hardening, live SSE output, token/cost tracking, and unified secret patterns
- [x] **v0.2.1** — Real-world Next.js + OpenCode SDK v2 (`@opencode-ai/sdk/v2` + `opencode serve`) revalidation, semantic `tsconfig.json` tamper check, and macOS/BSD `ps lstart` PID recycling guard
