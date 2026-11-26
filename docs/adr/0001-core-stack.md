# ADR 0001: Core Technology Stack

- **Status:** Accepted
- **Date:** 2026-11-26

## Context
AFH is a local-first engineering harness for a solo full-stack engineer running on Arch Linux (~16 GB RAM), requiring reliable state persistence, fast startup, and zero mandatory cloud/GPU dependencies.

## Decision
- **Runtime & Language:** Node.js (v24+) with TypeScript (strict mode, ESM).
- **Persistence:** SQLite (using Node's built-in `node:sqlite` or `better-sqlite3` — starting with Node's built-in `node:sqlite` / `DatabaseSync` to minimize native build friction, with an abstraction layer).
- **Testing:** Node's built-in `node:test` and `node:assert/strict` for fast, zero-dependency unit and integration tests.
- **Artifacts & Config:** Markdown for human-readable artifacts; JSON/YAML for structured config.

## Consequences
- Minimal external dependencies and fast local execution.
- Easy to package and run as a local CLI without Docker, Redis, or hosted databases.
