# Security Policy

## Threat Model & Isolation
- AFH isolates each task in a dedicated **git worktree** (under `~/.afh/worktrees` by default). Optional Linux `bwrap` sandboxing (`sandbox: true` or `AFH_SANDBOX=1`) mounts the host read-only and restricts writes to the active worktree.
- **Repo config trust boundary:** Repository `.afh/config.json` files cannot execute `verificationChecks`, `workspaceSetup.commands`, or force `defaultWorkspaceMode: "in-place"` until explicitly approved via `afh trust` (or `--trust-repo-config` / `AFH_TRUST_REPO_CONFIG=1`), which pins a SHA-256 fingerprint in `~/.afh/trusted-repos.json`.
- **Agent permissions:** External CLI agents (`agy`, `claude`, `opencode`) run as subprocesses without in-process tool mediation. By default `agy` runs with `--mode accept-edits` plus a per-session `--settings` allow-rule (`command(*)`, `read_file(*)`); `--dangerously-skip-permissions` is gated behind global `agentPermissions: "skip"` (or `AFH_AGENT_PERMISSIONS=skip`).
- **Prompt & skill hygiene:** `.afh/skills` rejects symlinks and enforces a 64 KB cap; repo-sourced prompt sections are wrapped in `<untrusted_repo_data>` delimiters.
- Child agent processes and bootstrap commands receive a curated environment allowlist (`PATH`, `HOME`, `AFH_*`, and explicit provider keys; `extraEnvKeys` is global-only) rather than the full parent shell environment.
- `afh land` scans worktree diffs (including binary files) for `.env*` files, private keys (including encrypted/DSA), database URLs with credentials, and token patterns (`AKIA...`, `ghp_...`, `gho_/ghs_/ghu_/ghr_`, `github_pat_...`, `glpat-...`, `xox*`, `sk_live_...`, `AIza...`, `sk-...`, `npm_...`, `pypi-...`, `SG....`, generic key/token/password assignments with test-path/placeholder/constant-ref allow-lists) before applying changes.
- `afh ui` binds to `127.0.0.1`, validates `Host` and `Origin` headers, and requires `Content-Type: application/json` on mutating requests.

## Reporting a Vulnerability
Please report security issues privately by opening a GitHub Security Advisory or contacting the maintainers directly rather than filing a public issue.
