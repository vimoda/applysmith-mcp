# Handoff
Updated: 2026-12-04, branch `feat/local-run`.
## Goal
Run the MCP locally with SQLite and no Docker; keep PostgreSQL for servers.
## Done
`npm run local` (still Docker based) is in pull request #3. The plan for SQLite is written.
## Next
Start T1 in `odd/tasks/sqlite-local.md`.
## Decisions
SQLite only on loopback because it has no row-level security. MySQL and PGlite were rejected.
## Gotchas
Tests that start processes must kill them, or a failing run leaves them alive.
## Verify
`npm test`, `npm run typecheck`
## New machine
Node 26, `npm install`, Docker for the PostgreSQL tests.
