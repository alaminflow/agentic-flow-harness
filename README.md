# AlaminFlow Engineering Harness (AFH)

Local-first, agent-agnostic engineering automation harness built with TypeScript, Node.js, and SQLite.

## Prerequisites
- **Node.js** `>= 22.0.0` (tested on `v24.19.0`, uses built-in `node:sqlite` and `node:test`)
- **npm** `>= 10`
- **Git**

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Type-check & build
npm run build

# 3. Run the full test suite
npm test

# 4. Run CLI health check (uses in-memory DB for a quick check, or omit AFH_DB_PATH for ~/.afh/afh.sqlite)
AFH_DB_PATH=:memory: node dist/src/cli/index.js doctor
```

## CLI Commands
```bash
node dist/src/cli/index.js help
node dist/src/cli/index.js version
node dist/src/cli/index.js doctor
```

## Environment Variables
| Variable | Default | Description |
|---|---|---|
| `AFH_HOME` | `~/.afh` | Base directory for AFH state |
| `AFH_DB_PATH` | `~/.afh/afh.sqlite` | SQLite database path (or `:memory:`) |
| `AFH_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `AFH_LOG_JSON` | `false` | Set `1` or `true` for JSON-formatted logs |

## Project Progress
See [TASKS.md](./TASKS.md) for the live phase-by-phase checklist and [AFH_Master_System_Specification.md](./AFH_Master_System_Specification.md) for the full specification.
