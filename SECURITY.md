# Security Policy

## Threat Model & Isolation
- AFH isolates each task in a dedicated **git worktree**, not an OS-level container/VM sandbox.
- Child agent processes receive a curated environment allowlist (`PATH`, `HOME`, `AFH_*`, and explicit provider keys) rather than the full parent shell environment.
- `afh land` scans worktree diffs for `.env*` files, private keys, and common token patterns (`AKIA...`, `ghp_...`, `github_pat_...`, `glpat-...`, `xox*`, `sk_live_...`, `AIza...`, `sk-...`, and database URLs with credentials) before applying changes.
- `afh ui` binds to `127.0.0.1`, validates `Host` and `Origin` headers, and requires `Content-Type: application/json` on mutating requests.

## Reporting a Vulnerability
Please report security issues privately by opening a GitHub Security Advisory or contacting the maintainers directly rather than filing a public issue.
