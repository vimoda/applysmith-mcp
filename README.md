# applysmith-mcp

A remote, multi-user [MCP](https://modelcontextprotocol.io) server for job seekers and recruiters,
served over Streamable HTTP with SSE progress.

> **Early stage. Not ready for production.** There is no privacy notice yet, and the LinkedIn export
> column names are assumptions that have not been checked against a real export.

## What works today

| Tool | What it does |
|---|---|
| `account_get`, `account_set_roles` | your account and roles (`candidate`, `recruiter`) |
| `account_consent` | grant or revoke `profile_storage`; granting again needs `replaces` |
| `account_export`, `account_delete` | export or delete everything stored about you |
| `profile_get`, `profile_save`, `profile_delete` | one private profile (a subset of JSON Resume); saving needs consent |
| `profile_import_csv` | preview of LinkedIn export CSVs and differences; stores nothing |
| `profile_review` | profile, rubric and factual findings; the client model writes the review |
| `profile_review_save`, `profile_review_get` | stored proposals (latest 20 reviews) next to the current profile |
| `account_ping` | connectivity and progress streaming |

Planned: job search and matching, tailored resumes, public profiles and recruiter features.

## Privacy by design

- Everything is private by default. On PostgreSQL, row-level security also isolates each user.
- Photo, age, gender, marital status and nationality are not part of the profile model.
- The server calls no language model and receives no images.
- It does not scrape LinkedIn: you paste your own data export or screenshots in your chat client.

## Develop

Needs Node 26. The full test suite also needs Docker.

```
npm install
npm test            # both storages; starts a throwaway PostgreSQL container
npm run test:sqlite # SQLite only, no Docker
npm run typecheck
./ci/smoke.sh     # starts the Compose stack with throwaway values and checks it
```

`npm run dev` needs `AUTH_ISSUER`, `AUTH_AUDIENCE` and `DATABASE_URL`. Migrations run with `node src/migrate-main.ts`
using `MIGRATION_DATABASE_URL` (database owner) and `APP_DB_PASSWORD`.

## Use it locally (SQLite, no Docker)

Needs Node 26.

```
npm install
npm run local
```

This starts a throwaway token issuer and the server on `http://127.0.0.1:8123/mcp`, and prints the
command that connects Claude Code. Your data (`applysmith.db`), the signing key and a 30-day token
are kept in `~/.applysmith-local/`, readable only by you. `Ctrl+C` stops it. Claude Code stores the
token you give it: after 30 days, run `claude mcp remove applysmith` and connect again.

**For one person on their own machine.** SQLite has no row-level security, so the server refuses to
serve it on anything but a loopback address. Clients that run in the cloud, such as claude.ai, cannot
reach `localhost`. To serve others, use PostgreSQL.

To remove everything: `claude mcp remove applysmith` and `rm -r ~/.applysmith-local`.

Optional settings: `APPLYSMITH_LOCAL_PORT` (8123), `APPLYSMITH_LOCAL_ISSUER_PORT` (8124),
`APPLYSMITH_LOCAL_USER` (`local-user`), `APPLYSMITH_LOCAL_DIR`, and
`APPLYSMITH_LOCAL_DATABASE_URL` to use an already migrated PostgreSQL instead of SQLite.
The settings of the earlier Docker-based run (`APPLYSMITH_LOCAL_DB_PORT`, `APPLYSMITH_LOCAL_NAME`)
stop the run with a message.

## Configuration

| Variable | Default |
|---|---|
| `AUTH_ISSUER` | required: your OAuth/OIDC issuer, signing with RS256 |
| `AUTH_JWKS_URL` | `{AUTH_ISSUER}/.well-known/jwks.json` |
| `AUTH_REQUIRED_SCOPE` | `mcp:access` |
| `AUTH_AUDIENCE` | required: the audience your issuer puts in tokens for this server |
| `AUTH_ALLOW_ANY_AUDIENCE` | `true` skips the audience requirement. Only for issuers that cannot set one |
| `DATABASE_URL` | required. `postgres://…` with the `applysmith_app` role, or row-level security does not apply. `sqlite:<file>` only with a loopback `HOST` |
| `ALLOWED_HOSTS` | `127.0.0.1,localhost` |
| `HOST`, `PORT` | `127.0.0.1`, `8000` |

## Run on a server (PostgreSQL with Docker Compose)

Set `AUTH_ISSUER`, `AUTH_AUDIENCE`, `POSTGRES_PASSWORD` and `APP_DB_PASSWORD` (URL-safe values), create the network your
reverse proxy uses (`PROXY_NETWORK`, default `mcp-gateway`), then run `docker compose up -d --build`.
The proxy should terminate TLS, forward to `http://applysmith:8000` and not buffer responses.

Every `/mcp` request needs a Bearer token. Requests are limited to 6 MB, lists to 200 items, and
JSON-RPC batches are refused. Browser origins other than `https://claude.ai` get 403.

## Security

See [SECURITY.md](SECURITY.md) for known limitations and how to report a vulnerability.

## License

MIT
