# AlaminFlow Engineering Harness (AFH)

**AFH** is a local-first, agent-agnostic engineering automation harness built with **TypeScript**, **Node.js (`>= 22`)**, and **SQLite (`node:sqlite`)** for a solo full-stack engineer.

Instead of running an AI coding agent directly with no guardrails or verification, AFH wraps around your agent runtime (**Antigravity `agy`** by default, plus **OpenCode**, **Claude Code**, and a deterministic **Mock** adapter) to manage:
- **Project intelligence & layered config** (auto-detects package managers, frameworks, and verification scripts).
- **Bounded task lifecycle & dependencies** (state-machine transitions and cycle-checked DAGs in SQLite).
- **Context, memory & modular skills** (byte-budgeted file context, git-aware scoring, approved project conventions, and custom `.md`/`.json` skills).
- **Git worktree isolation** (agents edit safely in isolated worktrees so your main working tree stays clean until you `afh diff` and `afh land`).
- **Independent verification & feedback retries** (runs your real `typecheck`, `lint`, `build`, and `test` commands; feeds concrete failure logs back into retries).
- **Policy & approval gates** (workspace boundary enforcement, dangerous command denial, approval persistence, and secret redaction).
- **Run reports, CLI & local web dashboard** (Markdown run reports, full `afh` CLI, and `afh ui` dashboard on `127.0.0.1`).

---

## Prerequisites

- **Node.js** `>= 22.0.0` (tested on `v24.19.0`)
- **npm** `>= 10`
- **Git**
- At least one supported agent CLI installed on `PATH`:
  - **`agy`** (Antigravity CLI — **default**)
  - **`opencode`** (OpenCode CLI)
  - **`claude`** (Claude Code CLI)

---

## Installation & Verification

```bash
# 1. Clone / enter the repository and install dependencies
cd /home/asf/Harness/AFH
npm install

# 2. Type-check, build, and run the full test suite (43 tests across 25 suites)
npm run typecheck
npm test

# 3. Link the `afh` CLI globally so you can run it from any repository
npm link

# 4. Verify database migrations and detected agent runtimes
afh doctor
```

Expected `afh doctor` output:
- Initializes `~/.afh/afh.sqlite` (4 migrations applied).
- Reports `defaultAdapter: "agy"` and availability/versions for `opencode`, `claude`, `agy`, and `mock`.

---

## Daily Solo Full-Stack Workflow

### 1. Initialize Any Repository (One-Time)
```bash
cd ~/projects/my-fullstack-app
afh init
```
What `afh init` does:
- Validates the directory and registers it in SQLite (`projects` table).
- Detects your package manager (`pnpm`, `yarn`, `bun`, `npm`, `pip`, `cargo`, `go`), frameworks (`nextjs`, `react`, `vue`, `svelte`, `express`, `fastify`, `nestjs`, `hono`, `prisma`, `drizzle`, `tailwindcss`, `fastapi`, `django`), and scripts.
- Scaffolds `.afh/config.json` with auto-detected `verificationChecks` (e.g., `typecheck`, `lint`, `build`, `test`).
- Adds `.afh/` to `.gitignore`.

### 2. Delegate a Bounded Task
**Option A — One-shot (`afh quick`):**
```bash
afh quick "Add Zod validation to POST /api/orders and write unit tests"
```
**Option B — Structured (`create` → `plan` → `run`):**
```bash
afh task create \
  --title "Fix cart total rounding" \
  --description "Round subtotal to 2 decimal places and update cart tests" \
  --type bug-fix \
  --criteria "All cart unit tests pass" \
  --retry 2

afh plan <taskId>
afh run <taskId>                          # Uses default adapter (agy) + isolated git worktree
afh run <taskId> --adapter opencode      # Override runtime for this run
afh run <taskId> --adapter claude --model sonnet
afh run <taskId> --in-place              # Run directly in repo instead of worktree
```

### 3. Review, Verify & Land Changes
Because code tasks default to **`--worktree`**, your main repository remains untouched while the agent works and while `Verifier` runs your tests inside the worktree:
```bash
afh report <runId>       # Read the generated Markdown run report & verification evidence
afh diff <runId>         # Inspect tracked + untracked git diff inside the worktree
afh land <runId>         # Apply verified changes onto your repo and clean up worktree
# Or discard unwanted changes:
afh discard <runId>
```
> If your main repo has uncommitted changes, `afh land` blocks safely by default (pass `--force` to override).

### 4. Monitor via CLI or Local Web Dashboard
```bash
afh status               # JSON metrics (tasks, runs, tool calls, verification pass rate)
afh logs [taskId]        # Audit events from SQLite
afh ui                   # Starts local dashboard at http://127.0.0.1:4310
```

---

## CLI Command Reference

| Command | Description |
|---|---|
| `afh init [--name <name>] [--path <dir>]` | Initialize repo, detect stack, create `.afh/config.json` |
| `afh project add <path> \| list \| show [id] \| analyze [path]` | Manage registered repositories |
| `afh task create --title "..." [--type ...] [--criteria ...] [--priority N] [--depend <id>]` | Create a bounded task |
| `afh task list [--project <name>] [--status <s>]` | List tasks |
| `afh task show <id> \| cancel <id> \| depend <id> <depId>` | Inspect, cancel, or link task dependencies |
| `afh plan <taskId>` | Gather context, resolve checks, transition task to `planned` |
| `afh run <taskId> [--adapter agy\|opencode\|claude\|mock] [--model <m>] [--workflow <w>] [--worktree\|--in-place]` | Execute task through `Orchestrator` |
| `afh quick "<prompt>" [options]` | Create and run a task in one command |
| `afh resume <runId> [--adapter ...]` | Resume a failed or interrupted run from its last checkpoint/worktree |
| `afh stop <runId>` | Cancel an active run |
| `afh verify [--project <name>]` | Run configured verification checks standalone |
| `afh diff <runId>` | Show git diff from a run's worktree |
| `afh land <runId> [--force]` | Apply worktree patch to repository and clean up |
| `afh discard <runId>` | Remove worktree and delete temporary branch |
| `afh approve list \| accept <id> \| deny <id>` | Manage pending policy approvals |
| `afh memory add <kind> "<content>" \| approve <id> \| search <q> \| list \| delete <id>` | Manage persistent project knowledge (`decision`, `convention`, `fact`, `lesson`) |
| `afh workflow list \| show <name>` | Inspect built-in workflows and loaded skills |
| `afh logs [taskId]` | Inspect SQLite audit event log |
| `afh report <runId>` | Print Markdown run report |
| `afh status` | Print system metrics JSON |
| `afh doctor` | Check config, SQLite migrations, and installed agent runtimes |
| `afh ui [--port 4310]` | Start local web dashboard on `127.0.0.1` |

Add `--json` to any command for machine-readable JSON output.

---

## Configuration & Custom Skills

### Layered Configuration
Configuration is merged in order (later overrides earlier):
1. **Built-in defaults**: `defaultAdapter: "agy"`, `defaultWorkspaceMode: "worktree"`, `defaultRetryBudget: 2`, `defaultTimeoutMs: 300000`, `uiPort: 4310`
2. **Global config**: `~/.afh/config.json`
3. **Project config**: `<repo>/.afh/config.json`
4. **Environment variables**: `AFH_HOME`, `AFH_DB_PATH`, `AFH_ADAPTER`, `AFH_MODEL`, `AFH_LOG_LEVEL`, `AFH_LOG_JSON`, `AFH_UI_PORT`

Example `<repo>/.afh/config.json`:
```json
{
  "defaultAdapter": "agy",
  "defaultWorkspaceMode": "worktree",
  "defaultRetryBudget": 2,
  "autoAllowCommands": ["npm", "pnpm"],
  "verificationChecks": [
    { "name": "typecheck", "command": "npm", "args": ["run", "typecheck"] },
    { "name": "test", "command": "npm", "args": ["test"] }
  ]
}
```

### Custom Skills
Drop Markdown (`.md`) or JSON (`.json`) skill files into:
- Global: `~/.afh/skills/`
- Project-specific: `<repo>/.afh/skills/`

AFH automatically discovers and injects matching skills into the agent execution prompt.

---

## Architecture & Project Layout

```
src/
├── adapters/       # Runtime adapters (agy, opencode, claude, mock) & AdapterRegistry
├── cli/            # Zero-dependency CLI parser and command handlers
├── core/           # Config, logger, secret redaction, TaskEngine, ProjectRegistry,
│                   # ContextEngine, PromptBuilder, Orchestrator, WorkspaceManager,
│                   # MemoryStore, MetricsCollector, RunReporter
├── db/             # node:sqlite connection, 4 migrations (13 tables), repositories
├── policy/         # PolicyEngine (allow / require_approval / deny) & approvals
├── research/       # SourceManager for citation-backed Markdown artifacts
├── tools/          # ToolRegistry & bounded builtin tools (fs.read_file, git.status, terminal.exec)
├── ui/             # Local HTTP server & single-page dashboard (127.0.0.1)
├── verification/   # Independent Verifier & failure classification
└── workflows/      # Built-in workflows & disk skill loader

test/               # 25 test suites covering Phases 1–17 and Milestones 1–8
docs/               # Usage guide, architecture overview, and ADRs
```

### Security & Reliability Guarantees
- **Workspace boundaries**: `fs.read_file` rejects `../` traversal outside the workspace.
- **Hard-denied commands**: `rm`, `mkfs`, `dd`, `shutdown`, `reboot`, `halt`, and `poweroff` are always denied by `PolicyEngine`, even if listed in project `autoAllowCommands`.
- **Secret redaction**: API keys, bearer tokens, and sensitive object keys (`apiKey`, `token`, `secret`, `password`) are redacted in logs and run reports.
- **Independent verification**: Tasks are never marked `completed` on agent assertion alone; configured verification commands must exit `0`.

---

## Further Documentation
- [Usage & API Guide](./docs/usage-guide.md)
- [Architecture Overview](./docs/architecture.md)
- [ADR 0001: Core Stack](./docs/adr/0001-core-stack.md)
- [Implementation Checklist](./TASKS.md)
- [Master System Specification](./AFH_Master_System_Specification.md)
