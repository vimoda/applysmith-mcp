import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, expect, test } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'applysmith-local-'));

const freePort = () => new Promise<number>((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => resolve(port));
  });
});
const children: ChildProcess[] = [];

const hostileShellSettings = {
  DATABASE_URL: 'postgres://nobody:x@127.0.0.1:1/elsewhere',
  AUTH_ALLOW_ANY_AUDIENCE: 'true',
  ALLOWED_HOSTS: 'example.invalid',
  HOST: '0.0.0.0',
};
const unreachableDocker = { DOCKER_HOST: 'unix:///nonexistent' };

const env: Record<string, string | undefined> = {
  ...process.env,
  APPLYSMITH_LOCAL_DIR: dir,
  APPLYSMITH_LOCAL_PORT: String(await freePort()),
  APPLYSMITH_LOCAL_ISSUER_PORT: String(await freePort()),
  ...hostileShellSettings,
  ...unreachableDocker,
};

function launch(overrides: Record<string, string> = {}, cwd = process.cwd()) {
  const child = spawn(process.execPath, [resolve('scripts/local.mjs')], { cwd, env: { ...env, ...overrides } });
  children.push(child);
  const run = { child, output: '', exited: new Promise<number | null>((resolve) => child.on('close', resolve)) };
  child.stdout.on('data', (chunk) => { run.output += chunk; });
  child.stderr.on('data', (chunk) => { run.output += chunk; });
  return run;
}

async function killLeftoverRuns() {
  for (const child of children.filter((c) => c.exitCode === null && c.signalCode === null)) {
    const exited = new Promise((resolve) => child.on('exit', resolve));
    child.kill('SIGTERM');
    await exited;
  }
}

afterAll(async () => {
  await killLeftoverRuns();
  rmSync(dir, { recursive: true, force: true });
});

async function start(overrides: Record<string, string> = {}) {
  const run = launch(overrides);
  await expect.poll(() => (run.child.exitCode === null ? run.output : `exited: ${run.output}`), { timeout: 30_000 }).toContain('claude mcp add');
  return { run, stop: (signal: NodeJS.Signals = 'SIGINT') => (run.child.kill(signal), run.exited) };
}

async function call(token: string, tool: string, args: Record<string, unknown> = {}) {
  const client = new Client({ name: 't', version: '0' });
  const url = new URL(`http://127.0.0.1:${env.APPLYSMITH_LOCAL_PORT}/mcp`);
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const result = await client.callTool({ name: tool, arguments: args });
  await client.close();
  expect(result.isError).toBeFalsy();
  return result.structuredContent as any;
}

test('npm run local serves a working server without Docker and keeps data and token between runs', async () => {
  const first = await start();
  const tokenFile = join(dir, 'token.txt');
  const token = readFileSync(tokenFile, 'utf8');
  for (const file of ['token.txt', 'dev-key.json', 'applysmith.db']) expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
  expect(first.run.output).not.toContain(token);

  await call(token, 'account_consent', { purpose: 'profile_storage', granted: true });
  await call(token, 'profile_save', { profile: { basics: { name: 'Ada' } } });
  expect(await first.stop()).toBe(0);

  const second = await start();
  expect((await call(token, 'profile_get')).profile.basics.name).toBe('Ada');
  const concurrent = launch({ APPLYSMITH_LOCAL_ISSUER_PORT: String(await freePort()) });
  expect(await concurrent.exited).toBe(1);
  expect(concurrent.output).not.toContain('claude mcp add');
  expect(await second.stop('SIGHUP')).toBe(0);
}, 90_000);

test.each(['devdata', '..devdata', '.'])('the folder "%s" inside the repository is refused for keys and tokens', async (folder) => {
  const run = launch({ APPLYSMITH_LOCAL_DIR: folder });
  expect(await run.exited).toBe(1);
  expect(run.output).toContain('outside the repository');
  expect(existsSync(join(folder, 'dev-key.json'))).toBe(false);
});

test('the repository is recognised through a link or another spelling, and for the database file too', async () => {
  const link = join(dir, 'link-to-repo');
  symlinkSync(process.cwd(), link);
  const shouted = process.cwd().toUpperCase();
  const cases: Record<string, string>[] = [
    { APPLYSMITH_LOCAL_DIR: join(link, 'devdata') },
    { APPLYSMITH_LOCAL_DATABASE_URL: 'sqlite:leak.db' },
    { APPLYSMITH_LOCAL_DATABASE_URL: `sqlite:${join(link, 'leak.db')}` },
    ...(existsSync(shouted) ? [{ APPLYSMITH_LOCAL_DIR: join(shouted, 'devdata') }] : []),
  ];
  for (const overrides of cases) {
    const run = launch(overrides);
    expect(await run.exited).toBe(1);
    expect(run.output).toContain('outside the repository');
  }
  expect(['devdata', 'leak.db'].filter((name) => existsSync(name))).toEqual([]);
}, 60_000);

test.each(['APPLYSMITH_LOCAL_DB_PORT', 'APPLYSMITH_LOCAL_NAME'])('the removed setting %s stops the run instead of starting empty', async (name) => {
  const run = launch({ [name]: 'x' });
  expect(await run.exited).toBe(1);
  expect(run.output).toContain(`${name} is no longer used`);
  expect(run.output).toContain('APPLYSMITH_LOCAL_DATABASE_URL');
});

test('a relative database path means the same file for the check and for the server', async () => {
  const run = launch({ APPLYSMITH_LOCAL_DATABASE_URL: 'sqlite:relative.db' }, dir);
  await expect.poll(() => run.output, { timeout: 30_000 }).toContain('claude mcp add');
  expect([existsSync(join(dir, 'relative.db')), existsSync('relative.db')]).toEqual([true, false]);
  run.child.kill('SIGINT');
  await run.exited;
});

test('a busy port fails without a connect command', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const run = launch({ APPLYSMITH_LOCAL_PORT: String((server.address() as AddressInfo).port) });
  expect(await run.exited).toBe(1);
  expect(run.output).not.toContain('claude mcp add');
  server.close();
});

test('a PostgreSQL URL is used only when given for the local run', async () => {
  const run = launch({ APPLYSMITH_LOCAL_DATABASE_URL: 'postgres://nobody:secret-pass@127.0.0.1:1/missing' });
  await expect.poll(() => run.output, { timeout: 30_000 }).toContain('claude mcp add');
  expect(run.output).not.toContain('secret-pass');
  run.child.kill('SIGINT');
  await run.exited;
});
