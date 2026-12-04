#!/usr/bin/env bash
# Starts the Compose stack with throwaway values and checks it from the proxy network.
set -euo pipefail
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME="applysmith-smoke-$$"
export PROXY_NETWORK="$COMPOSE_PROJECT_NAME-proxy"
export AUTH_ISSUER=https://issuer.invalid AUTH_AUDIENCE=https://applysmith.invalid
export POSTGRES_PASSWORD=smoke-owner APP_DB_PASSWORD=smoke-app

cleanup() {
  status=$?
  [ "$status" -eq 0 ] || docker compose logs --no-color --tail 50 || true
  docker compose down --volumes --rmi local >/dev/null 2>&1 || true
  docker network rm "$PROXY_NETWORK" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

docker network create "$PROXY_NETWORK" >/dev/null
docker compose up -d --build

# Plays the part of the reverse proxy: the app publishes no ports.
docker run --rm -i --network "$PROXY_NETWORK" node:26-alpine node --input-type=module - <<'JS'
const base = 'http://applysmith:8000';
for (let attempt = 1; ; attempt++) {
  try {
    const { ok, status } = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
    if (ok) break;
    throw new Error(`health answered ${status}`);
  } catch (error) {
    if (attempt === 60) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
const checks = [
  ['health', '/health', {}, 200],
  ['no token', '/mcp', { method: 'POST' }, 401],
  ['bad token', '/mcp', { method: 'POST', headers: { authorization: 'Bearer nope' } }, 401],
  ['foreign origin', '/mcp', { method: 'POST', headers: { origin: 'https://evil.invalid' } }, 403],
];
for (const [name, path, init, expected] of checks) {
  const { status } = await fetch(base + path, init);
  console.log(`${name}: ${status}`);
  if (status !== expected) throw new Error(`${name}: expected ${expected}, got ${status}`);
}
JS

# The migrations created the schema and the application role can log in and query it.
# Row-level security itself is covered by the test suite.
rows=$(docker compose exec -T -e PGPASSWORD="$APP_DB_PASSWORD" postgres \
  psql -h 127.0.0.1 -U applysmith_app -d applysmith -tAc 'select count(*) from profiles')
[ "$rows" = 0 ] || { echo "unexpected profiles: $rows"; exit 1; }
echo "database: ok"
