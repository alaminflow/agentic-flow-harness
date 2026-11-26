# AlaminFlow Engineering Harness (AFH)

Local-first, agent-agnostic engineering automation harness built with TypeScript, Node.js (`>= 22`), and SQLite (`node:sqlite`).

AFH wraps coding agents (**Antigravity (`agy`)** by default, plus **OpenCode** and **Claude Code**) with project discovery, bounded context & memory injection, isolated git worktrees, safety policies, independent test verification, bounded feedback retries, Markdown run reports, a full CLI (`afh`), and a local web dashboard (`afh ui`).

## Prerequisites
- **Node.js** `>= 22.0.0` (tested on `v24.19.0`)
- **npm** `>= 10`
- **Git**
- At least one agent CLI on `PATH`: `agy` (default), `opencode`, or `claude`

## Install & Verify
```bash
# 1. Install dependencies, build, and run all tests
npm install
npm run typecheck
npm test

# 2. Link `afh` globally so you can run `afh` inside any repository
npm link

# 3. Verify health and detected agent runtimes
afh doctor
```

## Daily Solo Full-Stack Workflow
```bash
# 1. Inside any full-stack repository (Next.js, React, Express, Prisma, Python, Rust, Go...)
cd ~/projects/my-app
afh init                     # Registers repo, detects frameworks & scripts, creates .afh/config.json

# 2. One-shot task delegation (runs in isolated git worktree + verifies with your test scripts)
afh quick "Add Zod validation to POST /api/orders and write tests"

# OR structured planning & execution:
afh task create --title "Fix cart rounding" --type bug-fix --criteria "Unit tests pass"
afh plan <taskId>
afh run <taskId> --adapter opencode --worktree

# 3. Inspect evidence, review diff, and merge verified changes safely
afh report <runId>           # View Markdown report + verification evidence
afh diff <runId>             # Review git diff in isolated worktree
afh land <runId>             # Apply verified changes to your repo and clean up worktree
# (or `afh discard <runId>` to throw away failed/unwanted changes)

# 4. Monitor & manage
afh status                   # Metrics summary
afh ui                       # Local web dashboard at http://127.0.0.1:4310
```

## Documentation
- [Usage & Daily Workflow Guide](./docs/usage-guide.md) — Full CLI reference, configuration layering, custom skills, memory, and programmatic API
- [Architecture Overview](./docs/architecture.md) — Logical flow and core boundaries
- [ADR 0001: Core Stack](./docs/adr/0001-core-stack.md) — Technology choices
- [Implementation Progress](./TASKS.md) — Phase & Milestone checklist
- [Master System Specification](./AFH_Master_System_Specification.md) — Authoritative specification
