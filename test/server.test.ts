import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTokenVerifier } from '../src/adapters/token-verifier.ts';
import { createHttpServer } from '../src/http.ts';
import { ISSUER, startIssuer } from './support/auth.ts';

const issuer = await startIssuer();
const server = createHttpServer({
  verify: createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access' }),
  allowedHosts: ['127.0.0.1'],
});
const requestInit = { headers: { authorization: `Bearer ${await issuer.token()}` } };
let base = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  issuer.close();
});

test.each([
  ['2026-07-28', { mode: { pin: '2026-07-28' } }, 'modern'],
  ['2025 era', { mode: 'legacy' }, 'legacy'],
] as const)('streams progress over SSE to a %s client', async (_name, versionNegotiation, era) => {
  const contentTypes: string[] = [];
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit,
    fetch: async (url, init) => {
      const response = await fetch(url, init);
      if (String(init?.body).includes('tools/call')) contentTypes.push(response.headers.get('content-type') ?? '');
      return response;
    },
  });
  const client = new Client({ name: 'test', version: '0.0.0' }, { versionNegotiation });
  await client.connect(transport);
  const progress: number[] = [];

  const result = await client.callTool(
    { name: 'account_ping', arguments: { steps: 3 } },
    { onprogress: (p) => progress.push(p.progress) },
  );

  expect(client.getProtocolEra()).toBe(era);
  expect(contentTypes).toEqual([expect.stringContaining('text/event-stream')]);
  expect(progress).toEqual([1, 2, 3]);
  expect(result.content).toEqual([{ type: 'text', text: 'pong after 3 steps' }]);
  await client.close();
});

test('account_ping waits delayMs between progress steps', async () => {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit }));
  const arrivals: number[] = [];

  await client.callTool(
    { name: 'account_ping', arguments: { steps: 3, delayMs: 100 } },
    { onprogress: () => arrivals.push(performance.now()) },
  );

  expect(arrivals[2]! - arrivals[0]!).toBeGreaterThanOrEqual(180);
  await client.close();
});

test('GET /health answers ok', async () => {
  const response = await fetch(`${base}/health`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});

test.each([
  ['https://evil.example', 403],
  ['http://claude.ai', 403],
  ['https://claude.ai', 200],
])('origin %s gets %i', async (origin, status) => {
  const response = await fetch(`${base}/health`, { headers: { origin } });
  expect(response.status).toBe(status);
});

test('unknown path gets 404', async () => {
  expect((await fetch(`${base}/nope`)).status).toBe(404);
});

test.each(['https://evil.example', 'null'])('origin %s cannot reach /mcp', async (origin) => {
  const response = await fetch(`${base}/mcp`, { method: 'POST', headers: { origin } });
  expect(response.status).toBe(403);
});

test.each([-1, 2001])('account_ping rejects delayMs %i', async (delayMs) => {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit }));

  const result = await client.callTool({ name: 'account_ping', arguments: { delayMs } });

  expect(result.isError).toBe(true);
  await client.close();
});
