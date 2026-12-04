# Handoff
Updated: 2026-12-04, branch `feat/sqlite-local`.
## Goal
Run the MCP locally with SQLite and no Docker; keep PostgreSQL for servers.
## Done
T1-T4 of `odd/tasks/sqlite-local.md`, independent verification and native review (approved after one correction).
## Next
Push `feat/sqlite-local` and open a new pull request (#3 merged without this work). The maintainer decides the merge. Follow-ups are at the end of the plan's log.
## Decisions
SQLite only on loopback because it has no row-level security. MySQL and PGlite were rejected.
## Gotchas
Tests that start processes must kill them, or a failing run leaves them alive.
## Verify
`npm test`, `npm run typecheck`
## New machine
Node 26, `npm install`, Docker for the PostgreSQL tests.
