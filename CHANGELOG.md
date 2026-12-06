# Changelog

## 0.2.1 — real-world build revalidation
### Added
- **OpenCode SDK integration:** `OpenCodeAdapter` now supports running sessions via `@opencode-ai/sdk/v2` against `opencode serve` with CLI fallback (`AFH_OPENCODE_MODE=cli` forces CLI mode).

### Fixed (found while building a production Next.js storefront through AFH)
- **R1 — Headless `agy` could not execute tools:** `--mode accept-edits` silently auto-denies `command` and `read_file` in print mode, so every real coding task failed. `AntigravityAdapter` now adds a per-session `--settings` allow-list (`command(*)`, `read_file(*)`) for non-review runs. `--dangerously-skip-permissions` remains gated behind `agentPermissions: "skip"`.
- **R2 — `afh land` blocked on untracked init artifacts:** the dirty-tree check counted untracked files, including `.afh/` and the `.gitignore` that `afh init` created, so landing failed immediately after initialisation. The check now ignores only `.afh/`, still blocks other tracked/untracked changes, and `afh init` no longer creates a `.gitignore` when the repo has none.
- **R3 — Next.js build rewrites tripped tamper detection:** `next build` reformats `tsconfig.json` and adds `allowJs`, which was reported as verification tampering. Tamper detection now parses JSONC and compares semantics: strict-family flags, `include`, and `exclude` are enforced, while benign build-tool rewrites pass. Added a regression test.
- **R4 — Secret scanner false positives blocked landing:** placeholder passwords in test fixtures and constant references such as `password: DEFAULT_ADMIN_PASSWORD` were flagged as leaked secrets. Generic-assignment findings are now allow-listed for test paths, obvious fixture values, and constant/env references; high-confidence token shapes are still flagged everywhere. Added regression tests.
- **R6 — Read-only review gate was unusable with real `agy`:** the reviewer ran `--mode plan` without the headless allow-rule, so `command(Bash)` was auto-denied, the reviewer produced no `REVIEW_APPROVED`, and every `--review` run failed after retries. Review sessions now receive the same `command(*)`/`read_file(*)` allow-list; `--mode plan` still blocks edits and the orchestrator still fails closed if the worktree changes during review.
- **R5 — Land failure destroyed verified work:** when `afh auto --land` could not land a completed run, it marked the run and task failed. Landing failures now keep the task/run completed, emit a `land.failed` event, stop the queue with `land_failed`, and print the exact `afh land <runId>` remediation command.
- **Cross-platform PID start-time guard (`macos-latest` CI):** `getPidStartTime()` now falls back to `ps -o lstart= -p <pid>` on macOS and BSDs (alongside `/proc/<pid>/stat` on Linux), and `parsePidFile()` splits on the first `:` so `lstart` timestamps containing colons are preserved.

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
