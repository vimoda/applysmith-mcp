import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, expect, test } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'applysmith-local-'));
const name = `applysmith-local-test-${process.pid}`;
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

const freePort = () => new Promise<number>((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => resolve(port));
  });
});
const children: ChildProcess[] = [];
function launch(overrides: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['scripts/local.mjs'], { env: { ...env, ...overrides } });
  children.push(child);
  return child;
}

const env = {
  ...process.env,
  APPLYSMITH_LOCAL_DIR: dir,
  APPLYSMITH_LOCAL_NAME: name,
  APPLYSMITH_LOCAL_PORT: String(await freePort()),
  APPLYSMITH_LOCAL_ISSUER_PORT: String(await freePort()),
  APPLYSMITH_LOCAL_DB_PORT: String(await freePort()),
  // Settings left in the shell must not leak into the local run.
  AUTH_ALLOW_ANY_AUDIENCE: 'true',
  ALLOWED_HOSTS: 'example.invalid',
};

afterAll(async () => {
  for (const child of children.filter((c) => c.exitCode === null && c.signalCode === null)) {
    const exited = new Promise((resolve) => child.on('exit', resolve));
    child.kill('SIGTERM');
    await exited;
  }
  for (const args of [['rm', '-f', name], ['volume', 'rm', `${name}-data`]]) {
    try { docker(...args); } catch {}
  }
  rmSync(dir, { recursive: true, force: true });
});

const containers = () => docker('ps', '-a', '-q', '--filter', `name=^${name}$`);

/** A run that is expected to end by itself. */
function run(overrides: Record<string, string>) {
  const child = launch(overrides);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  return new Promise<{ code: number | null; output: string }>((resolve) => child.on('close', (code) => resolve({ code, output })));
}

async function occupied(work: (port: string) => Promise<void>) {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  await work(String((server.address() as AddressInfo).port));
  server.close();
}

async function start() {
  const child = launch();
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
  await expect.poll(() => (child.exitCode === null ? output : `exited: ${output}`), { timeout: 60_000 }).toContain('applysmith listening');
  await expect.poll(() => output, { timeout: 10_000 }).toContain('claude mcp add');
  return { output: () => output, stop: (signal: NodeJS.Signals = 'SIGINT') => (child.kill(signal), exited) };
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

test('npm run local serves a working server and keeps data and token between runs', async () => {
  const first = await start();
  const tokenFile = join(dir, 'token.txt');
  const token = readFileSync(tokenFile, 'utf8');
  for (const file of [tokenFile, join(dir, 'dev-key.json')]) expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(first.output()).toContain('claude mcp add');
  expect(first.output()).not.toContain(token);

  await call(token, 'account_consent', { purpose: 'profile_storage', granted: true });
  await call(token, 'profile_save', { profile: { basics: { name: 'Ada' } } });
  expect(await first.stop()).toBe(0);
  expect(containers()).toBe('');
  expect(statSync(join(dir, 'db-password')).mode & 0o777).toBe(0o600);

  // A changed database port applies to the next run, with the same data.
  env.APPLYSMITH_LOCAL_DB_PORT = String(await freePort());
  const second = await start();
  const concurrent = await run({ APPLYSMITH_LOCAL_ISSUER_PORT: String(await freePort()) });
  expect(concurrent.code).toBe(1);
  expect(concurrent.output).not.toContain('claude mcp add');
  expect((await call(token, 'profile_get')).profile.basics.name).toBe('Ada');
  expect(await second.stop('SIGHUP')).toBe(0);
  expect(containers()).toBe('');
  expect(existsSync('dev-key.json')).toBe(false);
}, 180_000);

test.each(['devdata', '..devdata', '.'])('the folder "%s" inside the repository is refused for keys and tokens', async (folder) => {
  const result = await run({ APPLYSMITH_LOCAL_DIR: folder });
  expect(result.code).toBe(1);
  expect(result.output).toContain('outside the repository');
  expect(existsSync(join(folder, 'dev-key.json'))).toBe(false);
}, 90_000);

test.each(['APPLYSMITH_LOCAL_PORT', 'APPLYSMITH_LOCAL_DB_PORT'])('a busy %s fails without a connect command or a leftover container', async (setting) => {
  await occupied(async (port) => {
    const result = await run({ [setting]: port });
    expect(result.code).toBe(1);
    expect(result.output).not.toContain('claude mcp add');
    expect(containers()).toBe('');
  });
}, 90_000);

test('stopping during startup leaves no database running', async () => {
  const child = launch();
  const exited = new Promise((resolve) => child.on('exit', resolve));
  await expect.poll(containers, { timeout: 30_000, interval: 20 }).not.toBe('');
  child.kill('SIGTERM');
  await exited;
  expect(containers()).toBe('');
}, 90_000);
