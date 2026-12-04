# SQLite for local use, PostgreSQL for servers
Objective: run the MCP locally with no Docker and no database server. Branch: `feat/sqlite-local`.
Delivery: ask-on-risk, one pull request. Runner: `npm test` (needs Docker), `npm run test:sqlite` (does not).

## How to work on this plan (any agent or person)
- Read `AGENTS.md`, then this file down to `## Log`. Do tasks in order; each lists its files and checks.
- Test first: write the test, see it fail, implement, see it pass. Then `npm run typecheck`.
- One commit per task, Conventional Commits, no AI attribution trailers. Never commit keys, tokens or `.env` files.
- Tick a task only after its checks were observed, and add the commit and evidence to `## Log`.
- Pushing, merging and releases are the maintainer's decisions.

## Specs
- S1: Storage is chosen by `DATABASE_URL`: `sqlite:<file path>` or `postgres://…`. PostgreSQL behaviour is unchanged.
- S2: The SQLite adapter implements `AccountRepository` and `ProfileRepository` with Node's built-in `node:sqlite` (no new dependency).
- S3: The database itself enforces: a profile or review needs `profile_storage` consent; a `recruiter_managed` profile is never public; kind and owner never change; revoking consent unpublishes; consents are never edited; one `self` profile per account.
- S4: SQLite has no row-level security, so every query filters by the subject, and the server refuses SQLite unless `HOST` is a loopback address.
- S5: The database file is readable by its owner only.
- S6: `npm run local` needs no Docker: it uses `sqlite:` in the local folder. `APPLYSMITH_LOCAL_DATABASE_URL=postgres://…` uses an already migrated PostgreSQL instead. A `DATABASE_URL` left in the shell is ignored. Keys and tokens stay outside the repository; the development token issuer stays.
- S7: The same behaviour tests run against both storages. `npm run test:sqlite` runs without Docker.
- S8: README documents local (SQLite) and server (PostgreSQL) use; `SECURITY.md` states the SQLite limitation; CI runs the SQLite tests in a job that does not use Docker. The server image and Compose keep PostgreSQL.

## Tasks
- [x] T1 (0818aa6) (S2, S3, S5, S7): `src/adapters/sqlite/{database,accounts,profiles}.ts`, `migrations/sqlite/001_initial.sql`, `test/storage.test.ts`, `test/support/storage.ts`, vitest projects. Check: both projects pass the same tests.
- [x] T2 (fe1d58d) (S1, S4): `src/config.ts`, `src/main.ts`, `test/config.test.ts`. Check: SQLite with a non-loopback `HOST` refuses to start.
- [x] T3 (86e547e) (S6): `scripts/local.mjs`, `test/local.test.ts`, `package.json`. Check: save a profile, restart, read it back, with no Docker.
- [x] T4 (8a24f61) (S8): `README.md`, `SECURITY.md`, `.github/workflows/ci.yml`.
- [ ] T5: independent verification of S1–S8, review, update pull request #3.
Risk: item 1 (stored personal data, new schema), item 2 (isolation between users, local tokens), item 5 (CI).

## Out of scope
MySQL; moving data between SQLite and PostgreSQL; public or recruiter features; ZIP upload.

## Log
- L1: "El mcp debe de ser posible ejecutar en local, sin docker y en lugar de posgres mysql, se puede?"
- L2: "En lugar de mysql puede ser sqlite"
- L3: "La idea es que en local se pueda usar sqlite y si quieren en servidor con posgresql"
- L4 (2026-12-04): "Si, aprobado, impleméntalo, pero genera el plan para poderlo seguir por cualquier AI Code Agent."
- Evidence: Node 26 ships SQLite 3.54.1 in `node:sqlite`. An embedded PostgreSQL (PGlite) over its socket always connected as superuser, which bypasses row-level security; not chosen.
- T1: RED missing module; GREEN 152 passed, 3 skipped (SQLite-only cases on PostgreSQL).
- T2: RED 6 failed; GREEN 162 passed.
- T3: RED 2 failed; GREEN `npm test` 161 passed, `npm run test:sqlite` 30 passed. T4 added the CI job and docs; smoke test passed.
- Next: T5.
- Verification of 538c594 failed S3 (raw SQL could restore a consent or take over a row) and S5 (a `file:` path made readable files), plus: repository reached through a link or spelling, concurrent first open, text PostgreSQL rejects, account tools untested on SQLite. Fixed in one batch; 169 tests passed, 6 skipped; `test:sqlite` 36 passed. A lock held by another program still pauses the server up to 2 s (documented).
- Native review review-a268bfd7d947f5d5: one correction (settings of the Docker run stop the new run, d956df7), then approved; 171 tests passed, 6 skipped. Follow-ups (non-blocking): PostgreSQL URL for the local run is not checked or migrated; reads take the SQLite write lock; a taken profile id raises a misleading message; consent errors are matched by text; `node scripts/local.mjs` run from another folder with a relative `sqlite:` path can write inside the repository.
- Next: update pull request #3; merge is the maintainer's decision.
- 2026-12-04: pull request #3 was merged with only the Docker runner. This work moved to `feat/sqlite-local` on top of main (same tree as the reviewed commit; commit ids above are from `feat/local-run`). Next: open a new pull request.
- L5 (2026-12-04, user, verbatim): "El código fuente de este proyecto debe de ser claro y limpio si algo tiene que tener comentarios para entenderse, entonces no está bien hecho y se tiene que refactorizar." All source comments removed by refactoring, with no behaviour change intended.
- Refactor 99749b1 (no comments): independent verification passed, native review review-68d2b3b31f454028 approved with non-blocking notes. Rationale that lived in comments moved to `AGENTS.md`. Still open: naming remarks (`createAccountTransactions`, `asPlainFilePath`, the migrate-twice loop); relative `sqlite:` path in `scripts/local.mjs` checked against the caller's folder; `test/request-limits.test.ts` "a body over 6 MB" can fail with `write EPIPE` (present before the refactor).
- L6 (2026-12-04, user): "Si dale" (fix the three pending items before pushing and opening the new pull request). Fixed: oversized requests are drained (up to 20 MB or 5 s) so the client receives the refusal instead of a reset; relative `sqlite:` paths in the local run are made absolute before the check; clearer names. RED 3 failed; GREEN 174 passed, 6 skipped.
- caafc45: independent verification passed, native review review-86df3d40668f1a60 approved; smoke test passed. Non-blocking remarks left: some names and unexplained limits, `sqlite:~/…` is not expanded, concurrent large authenticated requests have no cap (present before).
