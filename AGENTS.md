# Notes for coding agents

Remote multi-user MCP server (TypeScript, run directly by Node 26; no build step).

- Layout: `src/domain` (rules, no I/O), `src/adapters` (MCP tools, storage, tokens), `scripts` (local development), `migrations`.
- Checks: `npm test` (needs Docker), `npm run typecheck`, `./ci/smoke.sh`.
- Privacy rules that must keep holding: everything is private by default; no one reads another user's data; profiles a recruiter registers are never public; storing a profile needs consent.
- Errors returned to clients never carry internal details or stored content.
- Work on a branch and open a pull request; `main` is protected. Conventional Commits.
- Active plans live in `odd/tasks/`. `HANDOFF.md` says where the work stands.
