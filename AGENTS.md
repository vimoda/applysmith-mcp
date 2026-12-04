# Notes for coding agents

Remote multi-user MCP server (TypeScript, run directly by Node 26; no build step).

- Layout: `src/domain` (rules, no I/O), `src/adapters` (MCP tools, storage, tokens), `scripts` (local development), `migrations`.
- Checks: `npm test` (needs Docker), `npm run test:sqlite` (does not), `npm run typecheck`, `./ci/smoke.sh`.
- Two storages behind the same ports: a rule added to one must be added to the other, with a test in `test/storage.test.ts`.
- Source code must read clearly on its own. No comments: if something needs one to be understood,
  refactor it (names, small functions, named constants, tests). The only exception is the version
  tag after a pinned GitHub Action, which Dependabot maintains.
- Privacy rules that must keep holding: everything is private by default; no one reads another user's data; profiles a recruiter registers are never public; storing a profile needs consent.
- Errors returned to clients never carry internal details or stored content.
- Work on a branch and open a pull request; `main` is protected. Conventional Commits.
- Active plans live in `odd/tasks/`. `HANDOFF.md` says where the work stands.

## Decisions the code does not explain

- The profile model deliberately has no photo, age, gender, marital status or nationality fields.
- The LinkedIn CSV column names are assumptions: they were never checked against a real export.
- Granting a consent over an earlier decision must name it, so a late request cannot undo what the user decided since.
- A token check that fails for a reason not listed as a fault of the token means the keys could not be checked.
- SQLite paths are made absolute so that a `file:` prefix is never read as a URI.
- CI also runs weekly to catch advisories published while the code has not changed.
- A refused request body is drained (up to 20 MB or 5 s) before closing, so the client reads the refusal instead of a reset.
- The server handles `SIGTERM` and `SIGINT` because a container's first process ignores them otherwise.
- The local run requires a free port so that another run cannot answer its health check.
