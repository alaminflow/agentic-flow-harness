# AlaminFlow Engineering Harness (AFH)

Local-first, agent-agnostic engineering automation harness built with TypeScript, Node.js (`>= 22`), and SQLite (`node:sqlite`).

AFH coordinates tasks, project context, agent runtimes (e.g., OpenCode), bounded tools, safety policies, independent verification, git worktrees, memory, and observability in a single local SQLite-backed system.

## Prerequisites
- **Node.js** `>= 22.0.0` (tested on `v24.19.0`)
- **npm** `>= 10`
- **Git**

## Quick Start
```bash
# 1. Install dependencies
npm install

# 2. Build TypeScript
npm run build

# 3. Run the full test suite (29 tests across 17 phases)
npm test

# 4. Run CLI health check
AFH_DB_PATH=:memory: node dist/src/cli/index.js doctor
```

## CLI Commands
```bash
node dist/src/cli/index.js help       # Show help
node dist/src/cli/index.js version    # Show version
node dist/src/cli/index.js doctor     # Verify config, SQLite DB, and migrations
node dist/src/cli/index.js status     # Print system metrics JSON
node dist/src/cli/index.js projects   # List registered projects JSON
```

## Documentation
- [Usage & API Guide](./docs/usage-guide.md) — Environment variables, programmatic API examples, and subsystem reference
- [Architecture Overview](./docs/architecture.md) — Logical flow and core boundaries
- [ADR 0001: Core Stack](./docs/adr/0001-core-stack.md) — Technology choices
- [Implementation Progress](./TASKS.md) — Phase-by-phase checklist (Phases 0–17 complete)
- [Master System Specification](./AFH_Master_System_Specification.md) — Full specification
