# AFH Usage & API Guide

## 1. Environment Variables

| Variable | Default | Description |
|---|---|---|
| `AFH_HOME` | `~/.afh` | Base directory for AFH state |
| `AFH_DB_PATH` | `~/.afh/afh.sqlite` | SQLite database path (or `:memory:` for ephemeral runs) |
| `AFH_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `AFH_LOG_JSON` | `false` | Set `1` or `true` for JSON-formatted logs |

## 2. Core Subsystems

- **Persistence (`src/db/`)**: `openDatabase()`, `withTransaction()`, `runMigrations()`, `createRepositories()`.
- **Project & Context (`src/core/project-registry.ts`, `src/core/context-engine.ts`)**: `ProjectRegistry` validates paths and profiles repositories; `retrieveContext()` gathers bounded, provenance-tagged files.
- **Task Lifecycle (`src/core/task-engine.ts`)**: `TaskEngine` enforces valid status transitions, dependency cycle detection, and event logging.
- **Agent Adapters (`src/adapters/`)**: `AgentAdapter` interface with `OpenCodeAdapter` (CLI runtime) and `MockAgentAdapter` (offline testing).
- **Tools & Policy (`src/tools/`, `src/policy/`)**: `ToolRegistry` (`fs.read_file`, `git.status`, `terminal.exec`) guarded by `PolicyEngine` (`allow`, `require_approval`, `deny`) with SQLite `tool_calls` and `approvals` audit logs.
- **Verification & Orchestration (`src/verification/verifier.ts`, `src/core/orchestrator.ts`)**: `Verifier` runs independent checks and feeds failures into `Orchestrator` bounded retries.
- **Workspaces, Research, Memory, Metrics, UI**: `WorkspaceManager` (git worktrees), `SourceManager` (citation reports), `MemoryStore`, `MetricsCollector`, `createUiServer`.

## 3. Programmatic Example

```ts
import { loadConfig } from '../dist/src/core/config.js';
import { openDatabase } from '../dist/src/db/connection.js';
import { runMigrations } from '../dist/src/db/migrator.js';
import { ProjectRegistry } from '../dist/src/core/project-registry.js';
import { TaskEngine } from '../dist/src/core/task-engine.js';
import { Orchestrator } from '../dist/src/core/orchestrator.js';
import { OpenCodeAdapter } from '../dist/src/adapters/opencode-adapter.js';

const config = loadConfig();
const db = openDatabase(config.dbPath);
runMigrations(db);

const project = new ProjectRegistry(db).registerProject('my-app', '/path/to/my-app');
const task = new TaskEngine(db).createTask({
  projectId: project.id,
  title: 'Fix validation bug',
  description: 'Return 400 on empty email.',
  type: 'bug-fix',
  retryBudget: 2,
});

const result = await new Orchestrator(db).runTask({
  taskId: task.id,
  adapter: new OpenCodeAdapter(),
  verificationProfile: {
    name: 'tests',
    checks: [{ name: 'unit', command: 'npm', args: ['test'] }],
  },
});

console.log(result);
db.close();
```

## 4. Verification Commands

```bash
npm run typecheck   # TypeScript type-check only
npm run build       # Compile to dist/
npm test            # Build + run all 29 tests
```
