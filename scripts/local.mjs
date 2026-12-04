// Local development only: PostgreSQL in Docker, a throwaway token issuer and the server,
// all bound to 127.0.0.1. Never use it to serve other people.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair, importJWK, SignJWT } from 'jose';

const settings = process.env;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = settings.APPLYSMITH_LOCAL_DIR || join(homedir(), '.applysmith-local');
const db = settings.APPLYSMITH_LOCAL_NAME || 'applysmith-local-db';
const port = settings.APPLYSMITH_LOCAL_PORT || '8123';
const issuerPort = Number(settings.APPLYSMITH_LOCAL_ISSUER_PORT || 8124);
const dbPort = settings.APPLYSMITH_LOCAL_DB_PORT || '5439';
const user = settings.APPLYSMITH_LOCAL_USER || 'local-user';
const issuer = 'https://local.issuer.invalid';
const audience = 'applysmith-local';

function fail(message) {
  console.error(`applysmith local run failed: ${message}`);
  process.exit(1);
}
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** Keys and tokens stay outside the repository, readable by their owner only. */
function writeSecret(path, text) {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

mkdirSync(dir, { recursive: true, mode: 0o700 });
const keyFile = join(dir, 'dev-key.json');
if (!existsSync(keyFile)) {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  writeSecret(keyFile, JSON.stringify(await exportJWK(privateKey)));
}
const key = JSON.parse(readFileSync(keyFile, 'utf8'));
const publicKey = { kty: key.kty, n: key.n, e: key.e, kid: 'local', alg: 'RS256' };

await new Promise((resolve) => {
  createServer((_req, res) => res.end(JSON.stringify({ keys: [publicKey] })))
    .on('error', (error) => fail(`cannot serve the signing keys: ${error.message}`))
    .listen(issuerPort, '127.0.0.1', resolve);
});

try {
  try {
    docker('start', db);
  } catch {
    docker('run', '-d', '--name', db, '-e', 'POSTGRES_PASSWORD=local-owner', '-e', 'POSTGRES_DB=applysmith',
      '-v', `${db}-data:/var/lib/postgresql/data`, '-p', `127.0.0.1:${dbPort}:5432`, 'postgres:17-alpine');
  }
} catch (error) {
  fail(`cannot start PostgreSQL, is Docker running? ${error.stderr || error.message}`);
}
const stopDatabase = () => {
  try { docker('stop', db); } catch {}
};

const env = {
  ...process.env,
  HOST: '127.0.0.1',
  PORT: port,
  ALLOWED_HOSTS: '127.0.0.1,localhost',
  AUTH_ISSUER: issuer,
  AUTH_JWKS_URL: `http://127.0.0.1:${issuerPort}/jwks.json`,
  AUTH_AUDIENCE: audience,
  AUTH_ALLOW_ANY_AUDIENCE: '',
  AUTH_REQUIRED_SCOPE: 'mcp:access',
  MIGRATION_DATABASE_URL: `postgres://postgres:local-owner@127.0.0.1:${dbPort}/applysmith`,
  APP_DB_PASSWORD: 'local-app',
  DATABASE_URL: `postgres://applysmith_app:local-app@127.0.0.1:${dbPort}/applysmith`,
};

try {
  for (let attempt = 1; ; attempt++) {
    try {
      // Over TCP: the temporary server used during first initialization listens on the socket only.
      docker('exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'applysmith');
      break;
    } catch (error) {
      if (attempt === 60) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  execFileSync(process.execPath, ['src/migrate-main.ts'], { cwd: root, env, stdio: 'inherit' });
} catch (error) {
  stopDatabase();
  fail(`the database is not ready: ${error.message}`);
}

const tokenFile = join(dir, 'token.txt');
const token = await new SignJWT({ scope: 'mcp:access' })
  .setProtectedHeader({ alg: 'RS256', kid: 'local' })
  .setIssuer(issuer)
  .setAudience(audience)
  .setSubject(user)
  .setExpirationTime('30d')
  .sign(await importJWK(key, 'RS256'));
writeSecret(tokenFile, token);

const server = spawn(process.execPath, ['src/main.ts'], { cwd: root, env, stdio: 'inherit' });
server.on('exit', (code) => {
  stopDatabase();
  process.exit(code ?? 0);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));

console.log(`
To connect Claude Code, run in another terminal:

  claude mcp add --transport http applysmith http://127.0.0.1:${port}/mcp \\
    --header "Authorization: Bearer $(cat '${tokenFile}')"
`);
