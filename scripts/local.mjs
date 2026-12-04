// Local development only: PostgreSQL in Docker, a throwaway token issuer and the server,
// all bound to 127.0.0.1. Never use it to serve other people.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair, importJWK, SignJWT } from 'jose';

const settings = process.env;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = resolve(settings.APPLYSMITH_LOCAL_DIR || join(homedir(), '.applysmith-local'));
const db = settings.APPLYSMITH_LOCAL_NAME || 'applysmith-local-db';
const port = settings.APPLYSMITH_LOCAL_PORT || '8123';
const issuerPort = settings.APPLYSMITH_LOCAL_ISSUER_PORT || '8124';
const dbPort = settings.APPLYSMITH_LOCAL_DB_PORT || '5439';
const user = settings.APPLYSMITH_LOCAL_USER || 'local-user';
const issuer = 'https://local.issuer.invalid';
const audience = 'applysmith-local';

let ownsContainer = false;
let server;
let stopping = false;

/** The container is disposable; the data lives in its volume. */
function removeDatabase() {
  if (!ownsContainer) return;
  ownsContainer = false;
  for (const args of [['stop', db], ['rm', '-f', db]]) {
    try { docker(...args); } catch {}
  }
}
function fail(message) {
  removeDatabase();
  console.error(`applysmith local run failed: ${message}`);
  process.exit(1);
}
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
/** Keys, passwords and tokens stay outside the repository, readable by their owner only. */
function writeSecret(path, text) {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}
const listen = (httpServer, onPort) => new Promise((done, failed) => {
  httpServer.once('error', failed).listen(Number(onPort), '127.0.0.1', done);
});
async function requireFree(onPort, setting) {
  const probe = createServer();
  try {
    await listen(probe, onPort);
  } catch (error) {
    fail(`port ${onPort} is not available, set ${setting} to another one: ${error.message}`);
  }
  await new Promise((done) => probe.close(done));
}
/** Docker calls block, so signals that arrived meanwhile are handled here. */
const handleSignals = () => new Promise((done) => setTimeout(done, 10));
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopping = true;
    if (server) return server.kill('SIGTERM');
    removeDatabase();
    process.exit(130);
  });
}

const fromRoot = relative(root, dir);
// Compare the whole first segment: a folder named "..data" is still inside the repository.
if (fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)) fail(`APPLYSMITH_LOCAL_DIR must be outside the repository, got ${dir}`);

let existing = '';
try {
  existing = docker('ps', '-a', '--filter', `name=^${db}$`, '--format', '{{.State}}');
} catch (error) {
  fail(`cannot reach Docker, is it running? ${error.stderr || error.message}`);
}
if (existing === 'running') fail(`the container ${db} is already running. Stop the other run, or: docker rm -f ${db}`);
await requireFree(port, 'APPLYSMITH_LOCAL_PORT');
await requireFree(dbPort, 'APPLYSMITH_LOCAL_DB_PORT');

mkdirSync(dir, { recursive: true, mode: 0o700 });
const keyFile = join(dir, 'dev-key.json');
if (!existsSync(keyFile)) {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  writeSecret(keyFile, JSON.stringify(await exportJWK(privateKey)));
}
const passwordFile = join(dir, 'db-password');
if (!existsSync(passwordFile)) writeSecret(passwordFile, randomBytes(24).toString('hex'));
const ownerPassword = readFileSync(passwordFile, 'utf8').trim();
const appPassword = randomBytes(24).toString('hex');
const key = JSON.parse(readFileSync(keyFile, 'utf8'));
const publicKey = { kty: key.kty, n: key.n, e: key.e, kid: 'local', alg: 'RS256' };

try {
  await listen(createServer((_req, res) => res.end(JSON.stringify({ keys: [publicKey] }))), issuerPort);
} catch (error) {
  fail(`cannot serve the signing keys, set APPLYSMITH_LOCAL_ISSUER_PORT: ${error.message}`);
}

try {
  if (existing) docker('rm', db);
  ownsContainer = true;
  execFileSync('docker', ['run', '-d', '--name', db, '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=applysmith',
    '-v', `${db}-data:/var/lib/postgresql/data`, '-p', `127.0.0.1:${dbPort}:5432`, 'postgres:17-alpine'],
  { env: { ...process.env, POSTGRES_PASSWORD: ownerPassword }, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (error) {
  const reason = String(error.stderr || error.message);
  // Another run took the name first: its container is not ours to remove.
  if (reason.includes('is already in use by container')) ownsContainer = false;
  fail(`cannot start PostgreSQL: ${reason}`);
}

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
  MIGRATION_DATABASE_URL: `postgres://postgres:${ownerPassword}@127.0.0.1:${dbPort}/applysmith`,
  APP_DB_PASSWORD: appPassword,
  DATABASE_URL: `postgres://applysmith_app:${appPassword}@127.0.0.1:${dbPort}/applysmith`,
};

try {
  for (let attempt = 1; ; attempt++) {
    await handleSignals();
    try {
      // Over TCP: the temporary server used during first initialization listens on the socket only.
      docker('exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'applysmith');
      break;
    } catch (error) {
      if (attempt === 60) throw error;
      await pause(500);
    }
  }
  execFileSync(process.execPath, ['src/migrate-main.ts'], { cwd: root, env, stdio: 'inherit' });
} catch (error) {
  fail(`the database is not ready: ${error.message}\nIf its data was created with another APPLYSMITH_LOCAL_DIR, remove it: docker volume rm ${db}-data`);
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
await handleSignals();

server = spawn(process.execPath, ['src/main.ts'], { cwd: root, env, stdio: 'inherit' });
server.on('exit', (code) => {
  removeDatabase();
  process.exit(code ?? (stopping ? 0 : 1));
});

while (!(await fetch(`http://127.0.0.1:${port}/health`).then((response) => response.ok, () => false))) await pause(100);

console.log(`
To connect Claude Code, run in another terminal:

  claude mcp add --transport http applysmith http://127.0.0.1:${port}/mcp \\
    --header "Authorization: Bearer $(cat '${tokenFile}')"
`);
