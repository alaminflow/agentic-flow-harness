# AlaminFlow Engineering Harness (AFH)

[![Node.js](https://img.shields.io/badge/node-%3E%3D22.13.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)

> **A local-first, agent-agnostic control and reliability harness for solo full-stack engineers.**

AFH wraps coding agents (**Antigravity `agy`** by default, **OpenCode**, **Claude Code**, or a **Mock** adapter) with project intelligence, isolated git worktrees, independent test verification, bounded feedback retries, policy gates, SQLite persistence, a full CLI, and a local web dashboard.

---

## Table of Contents

- [Why AFH?](#why-afh)
- [Features](#features)
- [Architecture](#architecture)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Daily Full-Stack Workflow](#daily-full-stack-workflow)
- [CLI Reference](#cli-reference)
- [Configuration & Custom Skills](#configuration--custom-skills)
- [Security & Safety Model](#security--safety-model)
- [Testing & Verification](#testing--verification)
- [Project Status & Roadmap](#project-status--roadmap)
- [Documentation](#documentation)

---

## Why AFH?

Running an AI coding agent directly in your repository leaves you with no task history, no test-backed verification gate, and changes mixed straight into your working tree. AFH fixes that:

- **Independent verification:** Agents cannot mark a task complete by assertion alone — AFH runs your real `typecheck`, `lint`, `build`, and `test` commands and feeds concrete failures back into bounded retries.
- **Git worktree isolation:** Code tasks run in isolated git worktrees (`--worktree` by default) so your main working tree stays clean until you review `afh diff` and apply with `afh land`.
- **Agent-agnostic:** Switch between `agy`, `opencode`, and `claude` per repo or per run without changing your workflow.
- **Zero external infra:** Built on TypeScript, Node.js (`>= 22.13.0`), and built-in `node:sqlite` — no Docker, Redis, or cloud database required.

---

## Features

| Capability | Status | Details |
|---|---|---|
| **Runtime Adapters** | Built | `agy` (default), `opencode` (`@opencode-ai/sdk/v2` + CLI fallback via `AFH_OPENCODE_MODE=cli`), `claude`, `mock` via `AdapterRegistry` (with `--json-schema`, `--print-timeout`, token/cost usage tracking) |
| **Git Worktree Isolation** | Built | Automatic worktree creation, `workspaceSetup` (`copyFiles` + `commands`), tracked + untracked `diff`, atomic `cherry-pick` `land`, `undo`, & `discard` |
| **Independent Verifier** | Built | Auto-detects scripts (`typecheck`, `lint`, `build`, `test`, `pytest`, `cargo test`, `go test`), `verificationFailFast`, 300s default timeout, failure classification |
| **Orchestrator & Resume** | Built | Crash-safe atomic task claiming, 15s heartbeat, `plan`, `run`, `auto --parallel N` (continuous DAG pool), `quick`, `resume`, `stop`, `doctor --fix`, Markdown reports |
| **Trust, Sandboxing & Gates** | Built | Repo config fingerprinting (`afh trust`), optional Linux `bwrap` sandbox, workspace path-traversal guard, tamper detection, read-only `--review` gate, approval queue |
| **Context, Memory & Workflows** | Built | Byte-bounded git-aware context, approved `MemoryStore`, 7 built-in workflows, `.afh/skills/` loader, per-task-type `modelRouting` |
| **CLI & Local Web Dashboard** | Built | Global `afh` CLI (`--json` supported) + `afh ui` dashboard on `127.0.0.1:4310` with live SSE output streaming & token/cost metrics |
| **MCP Integrations** | Built | `McpRegistry` (`~/.afh/mcp.json` + `.afh/mcp.json`), templates (`context7`, `playwright`, `postgres`, `sqlite`, `github`), `afh mcp sync` |

---

## Architecture

```text
User / CLI (`afh`) / Local UI (`afh ui`)
  │
  ▼
TaskEngine (SQLite state machine & DAG dependencies)
  │
  ▼
Orchestrator
  ├── ProjectRegistry & Layered Config (~/.afh/config.json + .afh/config.json)
  ├── ContextEngine + MemoryStore + Workflow/Skill Loader
  ├── WorkspaceManager (isolated git worktree)
  ├── AgentAdapter (agy | opencode | claude | mock subprocesses + optional bwrap)
  ├── Verifier (independent command checks + failure classification)
  └── RunReporter (Markdown reports + SQLite artifacts & events)
```

---

## Prerequisites

- **Node.js** `>= 22.13.0` (tested on `v24.19.0`)
- **npm** `>= 10`
- **Git**
- At least one supported agent CLI installed on `PATH`:
  - **`agy`** (Antigravity CLI — **default**)
  - **`opencode`** (OpenCode CLI)
  - **`claude`** (Claude Code CLI)

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Type-check, build, and run all tests
npm run typecheck
npm test

# 3. Link `afh` globally
npm link

# 4. Verify database migrations and detected agent runtimes
afh doctor
```

---

## Daily Full-Stack Workflow

### 1. Initialize a Repository
```bash
cd ~/projects/my-fullstack-app
afh init
```
`afh init` registers the repository, detects your package manager (`pnpm`, `yarn`, `bun`, `npm`, `pip`, `cargo`, `go`) and frameworks (`nextjs`, `react`, `vue`, `svelte`, `express`, `fastify`, `nestjs`, `hono`, `prisma`, `drizzle`, `tailwindcss`, `fastapi`, `django`), and scaffolds and auto-trusts `.afh/config.json` (adding `.afh/` to `.gitignore` only if a `.gitignore` already exists).

### 2. Delegate Work (or Auto-Generate Tasks from a Spec)
```bash
# Decompose an approved spec/PRD into a dependency-ordered task list in SQLite
afh intake docs/SPEC.md --dry-run    # Preview first
afh intake docs/SPEC.md              # Create all tasks & dependencies

# Quick one-shot task (defaults to `agy` + isolated `--worktree`)
afh quick "Add Zod validation to POST /api/orders and write unit tests"

# Or structured lifecycle:
afh task create \
  --title "Fix cart total rounding" \
  --description "Round subtotal to 2 decimal places and update unit tests" \
  --type bug-fix \
  --criteria "All cart tests pass" \
  --retry 2

afh plan <taskId>
afh run <taskId>
afh run <taskId> --review               # Run fresh-context read-only review gate before completion
afh run <taskId> --adapter opencode
afh run <taskId> --adapter claude --model sonnet
afh run <taskId> --in-place

# Continuous parallel DAG execution across ready tasks (worktree mode required):
afh auto --parallel 3 --land --commit
```

### 3. Review, Verify, Land & Undo
```bash
afh report <runId>       # Read Markdown run report & verification evidence
afh diff <runId>         # Inspect tracked + untracked diff inside the worktree
afh land <runId> --commit # Atomically cherry-pick verified changes & persist commit SHA
afh undo <runId>         # Revert a landed commit if needed
# Or discard changes:
afh discard <runId>
# Reconcile stale runs, orphan PIDs, and pruned worktrees:
afh doctor --fix
```

### 4. Monitor & Dashboard
```bash
afh status               # Print JSON metrics
afh logs [taskId]        # View SQLite audit events
afh ui                   # Open local web dashboard at http://127.0.0.1:4310
```

---

## CLI Reference

| Command | Description |
|---|---|
| `afh init [--name <name>] [--path <dir>]` | Initialize repo, detect stack, scaffold `.afh/config.json` |
| `afh trust [--path <dir>]` | Inspect and approve executable settings in `.afh/config.json` |
| `afh intake <spec-file> [--dry-run] [--adapter ...]` | Decompose an approved spec/PRD into bounded tasks & dependencies |
| `afh project add <path> \| list \| show [id] \| analyze [path]` | Manage registered repositories |
| `afh task create --title "..." [--type ...] [--criteria ...] [--priority N] [--depend <id>]` | Create a bounded task |
| `afh task list [--project <name>] [--status <s>] [--all]` | List tasks (`--all` includes standalone verification tasks) |
| `afh task show <id> \| cancel <id> \| depend <id> <depId>` | Inspect, cancel, or link task dependencies |
| `afh plan <taskId>` | Gather context, resolve checks, transition task to `planned` |
| `afh next` | Show the next ready task (all dependencies completed) |
| `afh run [taskId] [--adapter agy\|opencode\|claude\|mock] [--model <m>] [--workflow <w>] [--worktree\|--in-place] [--review]` | Execute task (omit `taskId` to auto-run next ready task) |
| `afh auto [--limit N] [--parallel N] [--land] [--commit] [--review]` | Run ready tasks via continuous DAG worker pool (`--parallel > 1` requires worktree mode) |
| `afh quick "<prompt>" [options]` | Create and run a task in one command (pass `--type research` for non-editing runs; code types require a non-empty diff) |
| `afh resume <runId> [--adapter ...]` | Resume a failed or interrupted run from its last checkpoint/worktree |
| `afh stop <runId>` | Cancel an active run |
| `afh verify [--project <name>]` | Run configured verification checks standalone |
| `afh diff <runId>` | Show git diff from a run's worktree |
| `afh land <runId> [--commit] [--force] [--allow-dirty] [--allow-tampered] [--allow-secrets] [--allow-unverified]` | Atomically cherry-pick worktree changes to repository and clean up |
| `afh undo <runId>` | Revert a landed commit for a run |
| `afh discard <runId>` | Remove worktree and delete temporary branch |
| `afh approve list \| accept <id> \| deny <id>` | Manage pending policy approvals |
| `afh memory add <kind> "<content>" \| approve <id> \| search <q> \| list \| delete <id>` | Manage persistent project knowledge (`decision`, `convention`, `fact`, `lesson`) |
| `afh workflow list \| show <name>` | Inspect built-in workflows and loaded skills |
| `afh mcp list \| add <name> \| remove <name> \| sync` | Manage MCP servers (`context7`, `playwright`, `postgres`, `sqlite`, `github`) and sync to runtime config |
| `afh logs [taskId]` | Inspect SQLite audit event log |
| `afh report <runId>` | Print Markdown run report |
| `afh status` | Print system metrics JSON |
| `afh doctor [--fix]` | Check config, SQLite migrations, and installed agent runtimes (`--fix` reconciles stale runs, orphan PIDs, and missing worktrees) |
| `afh audit` | Audit current repo for AI-harness readiness |
| `afh ui [--port 4310]` | Start local web dashboard on `127.0.0.1` with live SSE run output streaming (`/api/runs/:id/stream`) |

Pass `--json` to any command for structured JSON output.

---

## Configuration & Custom Skills

### Layered Configuration
Merged in order (later overrides earlier):
1. **Defaults:** `defaultAdapter: "agy"`, `defaultWorkspaceMode: "worktree"`, `defaultRetryBudget: 2`, `defaultTimeoutMs: 900000`, `verificationFailFast: false`, `uiPort: 4310`
2. **Global:** `~/.afh/config.json`
3. **Project:** `<repo>/.afh/config.json`
4. **Environment:** `AFH_HOME`, `AFH_DB_PATH`, `AFH_ADAPTER`, `AFH_MODEL`, `AFH_LOG_LEVEL`, `AFH_LOG_JSON`, `AFH_UI_PORT`, `AFH_WORKTREE_DIR`, `AFH_TRUST_REPO_CONFIG`, `AFH_AGENT_PERMISSIONS`, `AFH_SANDBOX`, `AFH_OPENCODE_MODE` (`cli` forces CLI mode instead of `@opencode-ai/sdk/v2`)

```json
{
  "defaultAdapter": "agy",
  "defaultWorkspaceMode": "worktree",
  "defaultRetryBudget": 2,
  "autoAllowCommands": ["npm", "pnpm"],
  "modelRouting": {
    "feature": "gemini-2.5-pro",
    "documentation": "gemini-2.5-flash"
  },
  "workspaceSetup": {
    "copyFiles": [".env.example"],
    "commands": [{ "command": "pnpm", "args": ["install", "--frozen-lockfile"] }]
  },
  "verificationChecks": [
    { "name": "typecheck", "command": "npm", "args": ["run", "typecheck"] },
    { "name": "test", "command": "npm", "args": ["test"] }
  ]
}
```
> **Note:** Security-sensitive keys (`extraEnvKeys`, `agentPermissions`, `sandbox`) are **global-only** (`~/.afh/config.json`) and ignored in repository `.afh/config.json` files.

### Custom Skills
AFH loads `.md` and `.json` skill files from:
- `~/.afh/skills/` (global)
- `<repo>/.afh/skills/` (per-project)

Loaded skills are automatically injected into the agent prompt by `Orchestrator`.

---

## Security & Safety Model

- **Repo config trust boundary:** Repository `.afh/config.json` files cannot execute `verificationChecks`, `workspaceSetup.commands`, or force `in-place` mode until explicitly approved via `afh trust` (or `--trust-repo-config`), which pins a SHA-256 fingerprint of executable fields. `extraEnvKeys` is global-only.
- **Worktree & filesystem boundaries:** Code runs execute in isolated git worktrees under `~/.afh/worktrees` by default. `workspaceSetup.copyFiles` rejects `../` traversal and sibling-prefix paths; `.afh/skills` rejects symlinks. Optional Linux `bwrap` sandboxing (`sandbox: true` or `AFH_SANDBOX=1`) mounts the host read-only and restricts writes to the active worktree.
- **External agent permissions (no in-process tool mediation):** AFH launches external CLI agents (`agy`, `claude`, `opencode`) as subprocesses; it does not mediate individual tool calls inside those third-party binaries. By default `agy` runs with `--mode accept-edits` plus a per-session `--settings` allow-rule for the shell and read tools (`command(*)`, `read_file(*)`), because headless print mode cannot prompt for confirmations and would otherwise auto-deny every build/test command. `--dangerously-skip-permissions` is only used when `agentPermissions: "skip"` is configured globally.
- **Tamper detection & empty-diff guard:** Non-exempt tasks fail on empty diffs, and modifications/deletions to existing test files or verification/runner configs fail without `--review` or require `--allow-tampered` on `afh land`.
- **Read-only review gate:** `--review` runs a fresh-context review (`claude --permission-mode plan`, `agy --mode plan`) and fails closed if the worktree diff or status changes during review.
- **Land gate, atomic landing & undo:** `afh land` requires a completed run with passing verification (unless `--allow-unverified` is passed), uses split override flags (`--allow-dirty`, `--allow-tampered`, `--allow-secrets`, `--allow-unverified`), cherry-picks atomically with rollback on conflict, and records `land_commit_sha` for `afh undo <runId>`.
- **Environment scoping:** Agent and bootstrap subprocesses receive a minimal allowlisted environment; provider API keys are scoped per adapter.
- **Secret redaction & land scan:** Unified secret patterns (`src/core/secrets.ts`) mask credentials in live output, `run.output` events, `runs.error_message`, verification evidence, logs, and reports, and block secret leaks (including binary files) on `afh land`.
- **Local-only UI:** `afh ui` binds strictly to `127.0.0.1`, validates local `Host`/`Origin` headers, and requires `application/json` on mutating requests.

---

## Testing & Verification

```bash
npm run typecheck   # Strict TypeScript check
npm run build       # Compile TypeScript to dist/
npm test            # Run all unit & integration tests
```

---

## Project Status & Roadmap

All 17 specification phases, 11 daily-driver milestones, and v0.2.0 hardening tickets (P0–P2) are implemented and tested. See [CHANGELOG.md](./CHANGELOG.md) and [TASKS.md](./TASKS.md) for details.

## Documentation

- [Usage & Daily Workflow Guide](./docs/usage-guide.md)
- [Architecture Overview](./docs/architecture.md)
- [ADR 0001: Core Stack](./docs/adr/0001-core-stack.md)
- [Master System Specification](./AFH_Master_System_Specification.md)
- [Harness Audit & Remediation](./docs/audit/2026-12-03-harness-audit.md)
- [Real-World Revalidation Ledger](./docs/audit/2026-12-03-real-world-revalidation.md)
- [Changelog](./CHANGELOG.md)
- [Security Policy](./SECURITY.md)
