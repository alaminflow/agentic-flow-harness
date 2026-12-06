# AFH Daily Workflow & API Guide

## 1. Configuration Layering
AFH merges configuration in order (highest priority last):
1. Built-in defaults (`defaultAdapter: "agy"`, `defaultWorkspaceMode: "worktree"`, `defaultRetryBudget: 2`, `defaultTimeoutMs: 900000`, `verificationFailFast: false`, `agentPermissions: "accept-edits"`, `sandbox: false`, `uiPort: 4310`)
2. Global config: `~/.afh/config.json`
3. Project config: `<repo>/.afh/config.json` (auto-created by `afh init`)
4. Environment variables (`AFH_HOME`, `AFH_DB_PATH`, `AFH_ADAPTER`, `AFH_MODEL`, `AFH_LOG_LEVEL`, `AFH_LOG_JSON`, `AFH_UI_PORT`, `AFH_WORKTREE_DIR`, `AFH_TRUST_REPO_CONFIG`, `AFH_AGENT_PERMISSIONS`, `AFH_SANDBOX`, `AFH_OPENCODE_MODE`)

### Example `.afh/config.json`
```json
{
  "defaultAdapter": "agy",
  "defaultWorkspaceMode": "worktree",
  "defaultRetryBudget": 2,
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
> **Security invariant:** Repository `.afh/config.json` files cannot execute `verificationChecks`, `workspaceSetup.commands`, or force `defaultWorkspaceMode: "in-place"` until explicitly approved via `afh trust` (or `--trust-repo-config` / `AFH_TRUST_REPO_CONFIG=1`), which pins a SHA-256 fingerprint in `~/.afh/trusted-repos.json`. `extraEnvKeys`, `agentPermissions`, and `sandbox` are global-only (never accepted from repo config), and project configuration cannot override `AFH_HOME` or `AFH_DB_PATH`.

## 2. Complete CLI Reference

### Setup & Projects
- `afh init [--name <name>] [--path <dir>]` — Register current repo, auto-detect frameworks/scripts, create and auto-trust `.afh/config.json` (does not create a `.gitignore` if the repo has none).
- `afh trust [--path <dir>]` — Inspect and approve executable settings in a repo's `.afh/config.json`.
- `afh project add <path> | list | show [idOrName] | analyze [path]` — Manage registered codebases.
- `afh doctor [--fix] [--json]` — Verify config, SQLite migrations, and probe installed `opencode`, `claude`, `agy`, and `mock` runtimes (`--fix` reconciles stale runs, orphan PIDs, and missing worktrees).
- `afh audit` — Audit the current repository for AI-harness readiness.

### Tasks, Planning & Execution
- `afh intake <spec-file> [--dry-run] [--max-tasks N] [--replace] [--adapter agy|opencode|claude|mock]` — Decompose an approved Markdown spec into bounded tasks and dependencies in SQLite.
- `afh task create --title "..." [--description "..."] [--type feature|bug-fix|refactor|test|...] [--criteria "..."] [--priority N] [--depend <id>]`
- `afh task list [--project <name>] [--status <status>] [--all]`
- `afh task show <id>` / `afh task cancel <id>` / `afh task depend <id> <depId>`
- `afh plan <taskId>` — Analyze context and verification checks before running.
- `afh next` — Show the next ready task (all dependencies completed).
- `afh run [taskId] [--adapter opencode|claude|agy|mock] [--model <m>] [--workflow <w>] [--worktree|--in-place] [--worktree-dir <dir>] [--review] [--trust-repo-config]` — Execute a task (omit `taskId` to run the next ready task).
- `afh auto [--limit N] [--parallel N] [--land] [--commit] [--review]` — Run ready tasks via continuous DAG worker pool (`--parallel > 1` requires worktree mode).
- `afh quick "<prompt>" [--type <type>] [--adapter ...] [--model <m>] [--worktree|--in-place] [--review]` — Create and run a bounded task in one step (`--type` defaults to `feature`, which requires a non-empty diff; use `--type research` for non-editing runs).
- `afh resume <runId>` — Resume a failed or interrupted run using its last checkpoint and active worktree.
- `afh stop <runId>` — Stop an active run.
- `afh verify [--project <name>]` — Run verification checks standalone.

### Git Worktrees & Approvals
- `afh diff <runId>` — Show tracked + untracked diff from the run's isolated worktree.
- `afh land <runId> [--commit] [--force] [--allow-dirty] [--allow-tampered] [--allow-secrets] [--allow-unverified]` — Apply verified worktree changes back onto your repository and clean up the worktree/branch.
- `afh undo <runId>` — Revert a landed commit for a run.
- `afh discard <runId>` — Discard worktree changes and clean up.
- `afh approve list | accept <id> | deny <id>` — Manage pending policy approval records.

### Knowledge, Workflows, Logs & Dashboard
- `afh memory add <decision|convention|fact|lesson> "<content>"` / `approve <id>` / `search <q>` / `list` / `delete <id>`
- `afh workflow list | show <name>` — Inspect built-in workflows and custom `.md`/`.json` skills from `~/.afh/skills/` and `<repo>/.afh/skills/`.
- `afh mcp list | add <templateOrName> [--local] | remove <name> | sync [--include-project]` — Configure MCP servers (`context7`, `playwright`, `postgres`, `sqlite`, `github`) and sync to `~/.gemini/config/mcp_config.json` (repo-scoped `.afh/mcp.json` is excluded unless `--include-project` is passed).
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
