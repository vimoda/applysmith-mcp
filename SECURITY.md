# Security policy

This project is at an early stage and has not had a penetration test. Do not run it with real
personal data without your own assessment.

## Reporting a vulnerability

Use **Report a vulnerability** under the repository's Security tab. Please do not open a public issue.

## Known limitations

- **No rate limiting.** The reverse proxy in front of the server must limit requests per user.
  Each request is bounded (6 MB, no batches, lists of 200), but an export of a full account can
  still answer with more than 100 MB and take several hundred MB of memory. Limit memory and
  requests per user accordingly.
- **No TLS.** The proxy must terminate TLS; do not expose the server or the database directly.
- **Consent after deletion.** Deleting an account removes its consent history, so a delayed
  consent request that arrives afterwards is accepted and creates a new account.
- **Audience check can be disabled.** `AUTH_ALLOW_ANY_AUDIENCE=true` accepts tokens issued for
  other services of the same issuer.
- **Database role.** Row-level security only applies when `DATABASE_URL` uses the `applysmith_app`
  role. The server does not check this at startup.
- **SQLite is single-user.** It has no row-level security: isolation relies on the application
  filtering by user. The server only accepts it on a loopback `HOST`; do not put a proxy in front of
  it to serve other people. The file is not encrypted. While another program holds a write lock on
  it, the whole server waits up to 2 seconds before failing the request.
- **Container image.** Base images are referenced by tag. CI scans the application image and fails
  on high or critical findings that have a fix; findings without a fix are not blocked, and the
  PostgreSQL image is not scanned.
