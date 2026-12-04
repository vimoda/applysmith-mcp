# Handoff
Updated: 2026-12-04, branch `feat/local-run`.
## Goal
Run the MCP locally with SQLite and no Docker; keep PostgreSQL for servers.
## Done
T1-T4 of `odd/tasks/sqlite-local.md`: SQLite adapter, selection by `DATABASE_URL`, local run without Docker, docs and CI.
## Next
T5: independent verification, review, update pull request #3.
## Decisions
SQLite only on loopback because it has no row-level security. MySQL and PGlite were rejected.
## Gotchas
Tests that start processes must kill them, or a failing run leaves them alive.
## Verify
`npm test`, `npm run typecheck`
## New machine
Node 26, `npm install`, Docker for the PostgreSQL tests.
