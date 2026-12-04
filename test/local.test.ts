import { execFileSync, spawn } from 'node:child_process';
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

afterAll(() => {
  for (const args of [['rm', '-f', name], ['volume', 'rm', `${name}-data`]]) {
    try { docker(...args); } catch {}
  }
  rmSync(dir, { recursive: true, force: true });
});

async function start() {
  const child = spawn(process.execPath, ['scripts/local.mjs'], { env });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
  await expect.poll(() => (child.exitCode === null ? output : `exited: ${output}`), { timeout: 60_000 }).toContain('applysmith listening');
  return { output: () => output, stop: () => (child.kill('SIGINT'), exited) };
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
  expect(docker('inspect', '-f', '{{.State.Running}}', name)).toBe('false');

  const second = await start();
  expect((await call(token, 'profile_get')).profile.basics.name).toBe('Ada');
  expect(await second.stop()).toBe(0);
  expect(existsSync('dev-key.json')).toBe(false);
}, 180_000);
