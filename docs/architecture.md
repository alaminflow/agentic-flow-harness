# AFH Architecture Overview

AFH (AlaminFlow Engineering Harness) is a local-first, agent-agnostic control and reliability harness.

## Logical Flow
```
User / CLI
  -> Task Intake & Planner
  -> Orchestrator
  -> Context Engine & Workflow
  -> Agent Adapter (`opencode` via `@opencode-ai/sdk/v2` + `opencode serve` with CLI fallback; `agy`, `claude`, `mock` subprocesses; optional `bwrap` sandbox)
  -> Feedback / Events -> Verification -> Review / Acceptance -> Report / Handoff
  -> Persistent State (SQLite) & Evaluation
```

## Core Boundaries
1. **Core orchestration** must not depend on a particular agent runtime.
2. **Runtime-specific behavior** belongs in adapters (`src/adapters/`), which integrate via `@opencode-ai/sdk/v2` (`opencode`, with CLI fallback) or launch external CLI agents (`agy`, `claude`, `mock`) as subprocesses with optional Linux `bwrap` filesystem sandboxing rather than mediating individual in-process tool calls (`src/tools/` and `src/policy/` are not wired into external agent subprocesses).
3. **Trust & isolation boundaries** enforce repo-config fingerprinting (`afh trust`), isolated git worktrees (`src/core/workspace-manager.ts`), cross-platform PID start-time tracking (`Linux /proc` + `macOS/BSD ps lstart`), tamper detection, and land-time secret scanning (`src/core/secrets.ts`).
4. **Verification** is an independent subsystem (`src/verification/`), not an agent prompt.
5. **CLI and optional UI** call the same core services (`src/core/`).
6. **External tools and retrieved content** are untrusted inputs.
7. **State transitions** are enforced in code and persisted in SQLite (`src/db/`).
