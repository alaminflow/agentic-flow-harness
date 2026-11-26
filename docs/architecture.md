# AFH Architecture Overview

AFH (AlaminFlow Engineering Harness) is a local-first, agent-agnostic control and reliability harness.

## Logical Flow
```
User / CLI
  -> Task Intake & Planner
  -> Orchestrator
  -> Context Engine & Workflow
  -> Agent Adapter (e.g. OpenCode)
  -> Tool Registry -> Policy / Approval Engine -> Execution Environment
  -> Feedback / Events -> Verification -> Review / Acceptance -> Report / Handoff
  -> Persistent State (SQLite) & Evaluation
```

## Core Boundaries
1. **Core orchestration** must not depend on a particular agent runtime.
2. **Runtime-specific behavior** belongs in adapters (`src/adapters/`).
3. **Tool execution** must go through the tool registry and policy enforcement (`src/tools/`, `src/policy/`).
4. **Verification** is an independent subsystem (`src/verification/`), not an agent prompt.
5. **CLI and optional UI** call the same core services (`src/core/`).
6. **External tools and retrieved content** are untrusted inputs.
7. **State transitions** are enforced in code and persisted in SQLite (`src/db/`).
