# AFH Daily Workflow & API Guide

## 1. Configuration Layering
AFH merges configuration in order (highest priority last):
1. Built-in defaults (`defaultAdapter: "agy"`, `defaultWorkspaceMode: "worktree"`, `defaultRetryBudget: 2`, `uiPort: 4310`)
2. Global config: `~/.afh/config.json`
3. Project config: `<repo>/.afh/config.json` (auto-created by `afh init`)
4. Environment variables (`AFH_HOME`, `AFH_DB_PATH`, `AFH_ADAPTER`, `AFH_MODEL`, `AFH_LOG_LEVEL`, `AFH_LOG_JSON`, `AFH_UI_PORT`)

### Example `.afh/config.json`
```json
{
  "defaultAdapter": "agy",
  "defaultWorkspaceMode": "worktree",
  "defaultRetryBudget": 2,
  "verificationChecks": [
    { "name": "typecheck", "command": "npm", "args": ["run", "typecheck"] },
    { "name": "test", "command": "npm", "args": ["test"] }
  ]
}
```
> **Security invariant:** Project configuration cannot disable safety `deny` rules (`rm`, `mkfs`, `dd`, `shutdown`, `reboot`) or override `AFH_HOME` / `AFH_DB_PATH`.

## 2. Complete CLI Reference

### Setup & Projects
- `afh init [--name <name>]` — Register current repo, auto-detect frameworks/scripts, create `.afh/config.json`, add `.afh/` to `.gitignore`.
- `afh project add <path> | list | show [idOrName] | analyze [path]` — Manage registered codebases.
- `afh doctor [--json]` — Verify config, SQLite migrations, and probe installed `opencode`, `claude`, `agy`, and `mock` runtimes.

### Tasks, Planning & Execution
- `afh intake <spec-file> [--dry-run] [--adapter agy|opencode|claude|mock]` — Decompose an approved Markdown spec into bounded tasks and dependencies in SQLite.
- `afh task create --title "..." [--description "..."] [--type feature|bug-fix|refactor|test|...] [--criteria "..."] [--priority N] [--depend <id>]`
- `afh task list [--project <name>] [--status <status>]`
- `afh task show <id>` / `afh task cancel <id>` / `afh task depend <id> <depId>`
- `afh plan <taskId>` — Analyze context and verification checks before running.
- `afh run <taskId> [--adapter opencode|claude|agy|mock] [--model <m>] [--workflow <w>] [--worktree|--in-place]`
- `afh quick "<prompt>" [options]` — Create and run a bounded task in one step.
- `afh resume <runId>` — Resume a failed or interrupted run using its last checkpoint and active worktree.
- `afh stop <runId>` — Stop an active run.
- `afh verify [--project <name>]` — Run verification checks standalone.

### Git Worktrees & Approvals
- `afh diff <runId>` — Show tracked + untracked diff from the run's isolated worktree.
- `afh land <runId> [--force]` — Apply verified worktree changes back onto your repository and clean up the worktree/branch.
- `afh discard <runId>` — Discard worktree changes and clean up.
- `afh approve list | accept <id> | deny <id>` — Manage pending policy approvals.

### Knowledge, Workflows, Logs & Dashboard
- `afh memory add <decision|convention|fact|lesson> "<content>"` / `approve <id>` / `search <q>` / `list` / `delete <id>`
- `afh workflow list | show <name>` — Inspect built-in workflows and custom `.md`/`.json` skills from `~/.afh/skills/` and `<repo>/.afh/skills/`.
- `afh mcp list | add <templateOrName> [--local] | remove <name> | sync` — Configure MCP servers (`context7`, `playwright`, `postgres`, `sqlite`, `github`) and sync to `~/.gemini/config/mcp_config.json`.
- `afh logs [taskId]` — View SQLite audit events.
- `afh report <runId>` — Print the generated Markdown run report.
- `afh status` — Print system metrics.
- `afh ui [--port 4310]` — Launch the local web dashboard at `http://127.0.0.1:4310`.

## 3. Verification Commands
```bash
npm run typecheck   # Strict TypeScript check
npm run build       # Compile to dist/
npm test            # Full automated test suite
```
