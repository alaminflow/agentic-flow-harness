# Changelog

## 0.1.0 (Unreleased)
### Added
- **P0 Hardening:** Cross-process `afh stop` PID-group termination, process-runner `SIGKILL` escalation and 2 MB output cap, run concurrency lock, `workspaceSetup` bootstrap (`commands` + `copyFiles`), `auto --land` implying `--commit` + `SIGINT` handling, fail-closed read-only `--review` gate, empty-diff guard, env allowlist, UI `Host`/`Origin`/`Content-Type` CSRF protection, and `landWorktree` 3-way apply + `commitSha`/`undoCommit`.
- **P1 Reliability:** Capped retry feedback tail, deduplicated memory prompt byte budget, `git status --porcelain=v1 -z` parsing, expanded secret scanner patterns, and SQLite performance indexes.
- **P2 Features:** Per-task-type `modelRouting`, `GET /api/runs/:id/stream` SSE + `POST /api/runs/:id/stop` in `afh ui`, and parallel DAG execution (`afh auto --parallel N`).
- **P3 Hygiene:** MIT `LICENSE`, GitHub Actions CI matrix, `SECURITY.md`, and `CHANGELOG.md`.
