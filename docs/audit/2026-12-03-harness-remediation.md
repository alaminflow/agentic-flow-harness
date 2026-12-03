# AFH Harness Remediation & Update Ledger

**Date:** 2026-12-03
**Baseline commit before remediation:** `5a5fe08`
**Latest commit after remediation:** `a02dc22`
**Verification:** `npm test` (`tsc` + `node --test dist/test/**/*.test.js`) — **97/97 passing across 42 suites**
**Companion audit:** [2026-12-03-harness-audit.md](./2026-12-03-harness-audit.md)

This document records every bug, security gap, and robustness fix applied across Batch 1 and Audit Phases A–D so any developer or coding agent inspecting the repository in a new session has an accurate map of what changed, where it lives, and what remains open.

---

## 1. Summary by Phase & Commit

### Batch 1 — Execution-Path Fatal Fixes (`a33231b` .. `8d516bd`)

| Commit | ID(s) | What was fixed | Key files |
|---|---|---|---|
| `a33231b` | FATAL-1 | Wired `--review` flag in `handleRunOrQuick` and `handleResume` to `Orchestrator` | `src/cli/commands.ts`, `test/t6-readonly-review.test.ts` |
| `4545bda` | FATAL-2 | Extracted `CODE_TASK_TYPES`, aligned `executeLoop` to `includeSuggested = true`, failed closed when no checks resolve, and silenced `handleVerify` stdout during `afh auto --json` | `src/core/orchestrator.ts`, `src/cli/commands.ts`, `test/p0-hardening.test.ts` |
| `89373dd` | FATAL-3 | Recreated and bootstrapped a fresh worktree on `resumeRun` when the prior worktree directory was pruned from disk instead of falling back to `project.root_path` | `src/core/orchestrator.ts`, `test/m5-orchestrator-v2.test.ts` |
| `0a90120` | FATAL-4, R-7 | Kept `heartbeatTimer` ticking through verification and review; added `isPidFileAlive` check in `reconcileDoctor` | `src/core/orchestrator.ts`, `test/t1-crash-safe.test.ts` |
| `8d516bd` | SEC-3 | Applied `redactSecrets` in `flushOutput` before persisting `run.output` events | `src/core/orchestrator.ts`, `test/t9-live-output-sse.test.ts` |

### Phase A — Choke Points & Data Integrity (`bf384e8` .. `4dc51dc`)

| Commit | Audit ID(s) | What was fixed | Key files |
|---|---|---|---|
| `bf384e8` | A1, K13 | Enforced `run.status === 'completed'` and passing verification on `landWorktree`; split `--force` into `--allow-dirty`, `--allow-tampered`, `--allow-secrets`, `--allow-unverified` (with loud warning when `--force` is used) | `src/core/workspace-manager.ts`, `src/cli/args.ts`, `src/cli/commands.ts`, `test/t2-atomic-land.test.ts` |
| `7ccd498` | E1, E2, E3, K15, K16 | Rolled back temporary worktree commit (`git reset --soft HEAD~1`) on cherry-pick conflict so `diff`/retry preserve work; verified `HEAD~1 === headBefore` before non-commit reset; added `worktreeBaseDir` (`<homeDir>/worktrees`, `AFH_WORKTREE_DIR`); aborted `git revert` on `undoCommit` error; cleaned up worktree/branch if DB insert fails | `src/core/config.ts`, `src/core/workspace-manager.ts`, `src/core/orchestrator.ts`, `src/cli/commands.ts`, `test/t2-atomic-land.test.ts` |
| `1bdafa8` | A3, G1, D1, R-2 | Changed `AntigravityAdapter` read-only mode from invalid `--mode default` to `--mode plan`; added `review` to `BOOLEAN_FLAGS` so `afh run --review <id>` no longer consumes `<id>`; rejected `--review --in-place`; snapshotted `git status` + diff hash before/after review and failed closed on worktree mutation; used `modelRouting` for review | `src/cli/args.ts`, `src/cli/commands.ts`, `src/adapters/antigravity-adapter.ts`, `src/core/orchestrator.ts`, `test/t6-readonly-review.test.ts` |
| `92fef9a` | A2 | Updated `detectTamperedFiles` to flag modified/deleted existing test files and expanded runner configs (`vitest`, `jest`, `playwright`, `.mocharc`, `pytest.ini`, `conftest.py`, `Makefile`, `scripts/test.*`) while still permitting brand-new untracked test files | `src/core/orchestrator.ts`, `test/t5-tamper-emptydiff.test.ts` |
| `4dc51dc` | F1, D2 | Added `safeWriteReport` so report-write failures emit `report.write_failed` without failing completed runs; guarded `catch` from overwriting completed/cancelled runs; validated `TaskType` against `ALL_TASK_TYPES` in `TaskEngine` and CLI; inverted code-task check to `NON_CODE_TASK_TYPES` so unknown/non-exempt types fail closed | `src/db/types.ts`, `src/core/task-engine.ts`, `src/cli/commands.ts`, `src/core/orchestrator.ts`, `test/p0-hardening.test.ts` |

### Phase B — Trust Boundaries & Security (`5ff636d` .. `bb3fd70`)

| Commit | Audit ID(s) | What was fixed | Key files |
|---|---|---|---|
| `5ff636d` | C1, H1 | Fingerprinted executable repo config fields (`verificationChecks`, `workspaceSetup`, `defaultWorkspaceMode: 'in-place'`, `autoAllowCommands`, `extraEnvKeys`) in `<homeDir>/trusted-repos.json`; ignored untrusted executable repo settings until approved via `afh trust` / `--trust-repo-config` (`afh init` auto-trusts created config); restricted `extraEnvKeys` to global config; passed sanitized env to `bootstrapWorktree` | `src/core/config.ts`, `src/core/orchestrator.ts`, `src/cli/args.ts`, `src/cli/commands.ts`, `src/cli/index.ts`, `test/m1-config-init.test.ts`, `test/p0-hardening.test.ts` |
| `cabc8db` | H2, H3 | Rejected symlinks and enforced 64 KB cap in `loadSkillsFromDisk`; wrapped repo-sourced prompt sections in `<untrusted_repo_data>` delimiters; excluded project-scoped `.afh/mcp.json` from `McpRegistry.syncToRuntimeConfig` unless `--include-project` is passed | `src/workflows/loader.ts`, `src/core/prompt-builder.ts`, `src/mcp/registry.ts`, `src/cli/args.ts`, `src/cli/commands.ts`, `test/m10-mcp-skills.test.ts` |
| `a4c07c5` | H4, K17, K18 | Expanded `SECRET_PATTERNS` (`gho_/ghs_/ghu_/ghr_`, `npm_`, `pypi-`, `SG.`, encrypted/DSA keys, generic key/token/password assignments); added binary-file secret scanning in `scanChangesForSecrets`; added newline/tail buffering to `flushOutput`, redacted `onOutput`, `runs.error_message`, `Verifier` evidence/feedback, and plain-mode `Logger`; set `0700`/`0600` on DB dir/file | `src/core/secrets.ts`, `src/core/workspace-manager.ts`, `src/core/orchestrator.ts`, `src/verification/verifier.ts`, `src/core/logger.ts`, `src/db/connection.ts`, `test/t13-unified-secrets.test.ts` |
| `bb3fd70` | C2, C3 | Gated `--dangerously-skip-permissions` behind global `agentPermissions: "skip"` (defaulting `agy` to `--mode accept-edits`); added opt-in Linux `bwrap` sandbox (`sandbox: true` / `AFH_SANDBOX=1` via `buildSandboxArgs`); updated `README.md` Security & Safety Model to reflect actual runtime guarantees | `src/core/config.ts`, `src/adapters/types.ts`, `src/adapters/antigravity-adapter.ts`, `src/adapters/process-runner.ts`, `src/core/orchestrator.ts`, `test/m2-adapters.test.ts`, `README.md` |

### Phase C — Concurrency, Leases, Verifier & DAG (`98816e8` .. `6f878ab`)

| Commit | Audit ID(s) | What was fixed | Key files |
|---|---|---|---|
| `98816e8` | J1 | Set `PRAGMA busy_timeout = 5000` before `PRAGMA journal_mode = WAL` with busy retry; serialized `runMigrations` inside a single `BEGIN IMMEDIATE` transaction and tolerated `duplicate column name` | `src/db/connection.ts`, `src/db/migrator.ts`, `test/phase1.test.ts` |
| `a7b2a68` | B1, F2, F3, K5 | Loaded/validated config before `claimForRun`; started `heartbeatTimer` before worktree/bootstrap; stored `pid:startTime` from `/proc/<pid>/stat` to detect recycled PIDs; reconciled wedged `running`/`verifying` tasks with 0 active runs in `reconcileDoctor`; guarded `stopRun` against terminal runs | `src/core/orchestrator.ts`, `test/t1-crash-safe.test.ts` |
| `2b10702` | D3, K30, R-4 | Replaced `execFile` in `Verifier` with `spawn(..., { detached: true })`, 10 MB output cap, and `SIGTERM` → `SIGKILL` process-group termination on timeout, abort, or overflow | `src/verification/verifier.ts`, `test/t7-verifier.test.ts` |
| `6f878ab` | F4, K7, R-1 | Propagated `blocked` status transitively to dependent tasks on failure/cancellation and unblocked on completion; caught task promise rejections in `handleAuto`; exited `1` with `stopReason: 'blocked'` when queued tasks remain blocked | `src/core/task-engine.ts`, `src/cli/commands.ts`, `test/m11-auto-queue.test.ts` |

### Phase D — CLI, UI, Intake & Prompts (`9d10bae` .. `a02dc22`)

| Commit | Audit ID(s) | What was fixed | Key files |
|---|---|---|---|
| `9d10bae` | G2, G3, K20 | Rejected unknown CLI flags via `findUnknownFlags` (exit 2); validated `--limit` and `--parallel`; handled DB/config startup errors cleanly (including `afh doctor`); ignored `EPIPE` on stdout | `src/cli/args.ts`, `src/cli/index.ts`, `src/cli/commands.ts`, `test/phase1.test.ts` |
| `93ceaad` | G4, K2, K3, K21 | Added SSE error/keepalive/close cleanup in `createUiServer` and `server.closeAllConnections?.()` in `handleUi`; deduplicated `EventSource` messages by event ID in `dashboard.ts`; bounded run-detail events to 500; returned `0` (not `1`) for `verificationPassRate` when 0 verifications exist and added `cancelledTasks` | `src/ui/server.ts`, `src/ui/dashboard.ts`, `src/cli/commands.ts`, `src/core/metrics.ts`, `test/m7-ui.test.ts` |
| `1f433ab` | G5 | Added `--max-tasks` cap (default 50), duplicate-spec SHA-256 guard (`--replace` to override), and surfaced adapter exit codes in `SpecIntakeEngine` | `src/core/intake.ts`, `src/cli/commands.ts`, `test/m9-intake.test.ts` |
| `a02dc22` | I1, I2 | Added `## Workspace`, `## Verification`, and `## Rules` to `buildExecutionPrompt`, capped `previousFeedback` at 8 KB, and added bounded content matching (`+8` capped at `+16`) in `retrieveContext` | `src/core/prompt-builder.ts`, `src/core/orchestrator.ts`, `src/core/context-engine.ts`, `test/m3-context-skills.test.ts` |

---

## 2. Notes & Remaining Follow-Ups for Future Sessions

- **Dead policy/tool code (`C3`, `K22`):** `src/policy/policy-engine.ts` and `src/tools/` are still present (`afh approve` UI/CLI routes use `PolicyEngine` for approval records), while `ToolRegistry` is not wired into the CLI-agent subprocess path. `README.md` now states this explicitly.
- **Worktree/adapter edge cases (`K24`–`K29`, `K11`, `K12`, `K14`, `K19`, `K31`):** Minor P2 polish items remain if needed later (e.g., `afh verify` synthetic task metrics `K12`, `opencode` token usage parsing `K28`, `status`/`logs` non-JSON formatting `K19`, `afh init` leaving `.gitignore` dirty `K11`, and hermetic `AFH_HOME` isolation across all 42 test files when `$HOME` is read-only `K31`).
- **Untracked audit artifacts:** `.audit/` and `docs/audit/` contain the original audit scripts/reports and this remediation ledger.
