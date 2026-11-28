# Changelog

## 0.2.0
### Security & Reliability (P0)
- **T1 — Crash-safe runs:** Atomic CAS `TaskEngine.claimForRun`, `executeLoop` crash recovery (`run.crashed` event), 15s run heartbeat (`runs.heartbeat_at`), `afh doctor --fix` stale-run/PID/worktree reconciliation, and `SIGTERM` handling.
- **T2 — Atomic landing & undo:** `landWorktree` commits in the worktree and uses `git cherry-pick -x` with `--abort` on conflict, persists `workspaces.land_commit_sha`, and adds `afh undo <runId>`.
- **T3 — Scoped env & sanitized review:** Scopes provider API keys per adapter (`agy` gets none, `claude` gets `ANTHROPIC_API_KEY`, `opencode` gets configured keys) with `extraEnvKeys` support, sanitizes review sessions with PID tracking, and fixes `copyFiles` path-traversal/sibling-prefix validation.
- **T4 — Parallel-auto & post-land verification:** Rejects `--parallel > 1` with `--in-place`, fails `afh auto --land` with `afh undo` hints when post-land verification fails, and hides `Standalone verification` tasks from default `afh task list` (show with `--all`).
- **T5 — Tamper detection & empty-diff guard:** Enforces empty-diff failure unconditionally for code tasks (`feature`, `bug-fix`, `refactor`, `test`), detects verification-config tampering (`package.json` scripts, test configs, deleted tests), and gates landing behind `--force` (`runs.requires_force_land`).

### Hardening & Features (P1)
- **T6 — Read-only reviewer:** Adds `readOnly` flag to `AgentExecutionRequest` (`claude --permission-mode plan`, `agy --mode default`) and sets `readOnly: true` on review sessions.
- **T7 — Verifier hardening:** 300s default timeout, 10 MB `maxBuffer`, `output_overflow` and `execution_error` (`ENOENT`) classifications, 50k-char evidence tail cap, `verificationFailFast`, and sanitized env / `AbortSignal` forwarding.
- **T8 — Bootstrap robustness:** Quote-aware command tokenizer, structured `{ command, args }` support in `workspaceSetup.commands`, stderr surfacing on failure, and `[bootstrap]` progress streaming.
- **T9 — Live output & UI fixes:** Persists throttled `run.output` events (500-event retention), adds SSE `id:` + `Last-Event-ID` resume and a live terminal pane in the dashboard, and passes `homeDir` to `createUiServer` for `POST /api/runs/:id/stop`.
- **T10 — Token & cost tracking:** Parses `usage` from `agy` and `claude` outputs, persists `input_tokens`, `output_tokens`, `cache_read_tokens`, and `cost_usd` on `runs`, and surfaces totals in `afh status` and the dashboard.
- **T11 — `agy` protocol upgrade (Phase A):** Adds `--json-schema`, `--print-timeout`, `structured_output` parsing, `CANCELED`/`INTERRUPTED` status mapping, and structured review gate evaluation.

### Performance & Hygiene (P2)
- **T12 — Continuous DAG scheduler:** Replaces wave barriers in `afh auto --parallel N` with a continuous worker pool and serialized landing.
- **T13 — Unified secret patterns:** Centralizes secret regexes in `src/core/secrets.ts` for both `redactSecrets` and `scanChangesForSecrets`.
- **T14 — Hygiene bundle:** Direct SQL prefix queries (`LIMIT 2`), README updates, `.docx` duplicate removal, and `0.2.0` release prep.

## 0.1.0
### Added
- **P0 Hardening:** Cross-process `afh stop` PID-group termination, process-runner `SIGKILL` escalation and 2 MB output cap, run concurrency lock, `workspaceSetup` bootstrap (`commands` + `copyFiles`), `auto --land` implying `--commit` + `SIGINT` handling, fail-closed read-only `--review` gate, empty-diff guard, env allowlist, UI `Host`/`Origin`/`Content-Type` CSRF protection, and `landWorktree` 3-way apply + `commitSha`/`undoCommit`.
- **P1 Reliability:** Capped retry feedback tail, deduplicated memory prompt byte budget, `git status --porcelain=v1 -z` parsing, expanded secret scanner patterns, and SQLite performance indexes.
- **P2 Features:** Per-task-type `modelRouting`, `GET /api/runs/:id/stream` SSE + `POST /api/runs/:id/stop` in `afh ui`, and parallel DAG execution (`afh auto --parallel N`).
- **P3 Hygiene:** MIT `LICENSE`, GitHub Actions CI matrix, `SECURITY.md`, and `CHANGELOG.md`.
