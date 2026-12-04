// Local development only: a throwaway token issuer and the server, bound to 127.0.0.1, with the
// data in a SQLite file. Never use it to serve other people.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair, importJWK, SignJWT } from 'jose';

const settings = process.env;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = resolve(settings.APPLYSMITH_LOCAL_DIR || join(homedir(), '.applysmith-local'));
const port = settings.APPLYSMITH_LOCAL_PORT || '8123';
const issuerPort = settings.APPLYSMITH_LOCAL_ISSUER_PORT || '8124';
const user = settings.APPLYSMITH_LOCAL_USER || 'local-user';
// Only a URL meant for this run: a DATABASE_URL left in the shell may belong to something else.
const databaseUrl = settings.APPLYSMITH_LOCAL_DATABASE_URL || `sqlite:${join(dir, 'applysmith.db')}`;
const issuer = 'https://local.issuer.invalid';
const audience = 'applysmith-local';

let server;
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopping = true;
    if (server) return server.kill('SIGTERM');
    process.exit(130);
  });
}

function fail(message) {
  console.error(`applysmith local run failed: ${message}`);
  process.exit(1);
}
/** Keys and tokens stay outside the repository, readable by their owner only. */
function writeSecret(path, text) {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}
const listen = (httpServer, onPort) => new Promise((done, failed) => {
  httpServer.once('error', failed).listen(Number(onPort), '127.0.0.1', done);
});
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Compares folders by identity, so links and other spellings of the repository are recognised. */
function insideRepository(path) {
  const repository = statSync(root);
  let current = resolve(path);
  while (!existsSync(current)) current = dirname(current);
  for (current = realpathSync(current); ; current = dirname(current)) {
    const { dev, ino } = statSync(current);
    if (dev === repository.dev && ino === repository.ino) return true;
    if (current === dirname(current)) return false;
  }
}
if (insideRepository(dir)) fail(`APPLYSMITH_LOCAL_DIR must be outside the repository, got ${dir}`);
if (databaseUrl.startsWith('sqlite:') && insideRepository(databaseUrl.slice('sqlite:'.length))) {
  fail('the SQLite file holds personal data: it must be outside the repository');
}

// The earlier Docker-based run kept its data elsewhere: starting an empty database would look like data loss.
for (const name of ['APPLYSMITH_LOCAL_DB_PORT', 'APPLYSMITH_LOCAL_NAME']) {
  if (settings[name]) fail(`${name} is no longer used: the local run keeps data in SQLite. Unset it, or point APPLYSMITH_LOCAL_DATABASE_URL at your PostgreSQL.`);
}

// A busy port means another run: the health check below must not answer for it.
const probe = createServer();
try {
  await listen(probe, port);
} catch (error) {
  fail(`port ${port} is not available, set APPLYSMITH_LOCAL_PORT to another one: ${error.message}`);
}
await new Promise((done) => probe.close(done));

mkdirSync(dir, { recursive: true, mode: 0o700 });
const keyFile = join(dir, 'dev-key.json');
if (!existsSync(keyFile)) {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  writeSecret(keyFile, JSON.stringify(await exportJWK(privateKey)));
}
let key;
try {
  key = JSON.parse(readFileSync(keyFile, 'utf8'));
} catch {
  fail(`${keyFile} is damaged. Delete it and run again.`);
}
const publicKey = { kty: key.kty, n: key.n, e: key.e, kid: 'local', alg: 'RS256' };
try {
  await listen(createServer((_req, res) => res.end(JSON.stringify({ keys: [publicKey] }))), issuerPort);
} catch (error) {
  fail(`cannot serve the signing keys, set APPLYSMITH_LOCAL_ISSUER_PORT: ${error.message}`);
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

server = spawn(process.execPath, ['src/main.ts'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: port,
    ALLOWED_HOSTS: '127.0.0.1,localhost',
    AUTH_ISSUER: issuer,
    AUTH_JWKS_URL: `http://127.0.0.1:${issuerPort}/jwks.json`,
    AUTH_AUDIENCE: audience,
    AUTH_ALLOW_ANY_AUDIENCE: '',
    AUTH_REQUIRED_SCOPE: 'mcp:access',
    DATABASE_URL: databaseUrl,
  },
});
server.on('exit', (code) => process.exit(code ?? (stopping ? 0 : 1)));

for (let attempt = 1; !(await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) }).then((response) => response.ok, () => false)); attempt++) {
  if (attempt === 100) {
    server.kill('SIGTERM');
    fail('the server did not become healthy');
  }
  await pause(100);
}

console.log(`
To connect Claude Code, run in another terminal:

  claude mcp add --transport http applysmith http://127.0.0.1:${port}/mcp \\
    --header "Authorization: Bearer $(cat '${tokenFile}')"
`);
