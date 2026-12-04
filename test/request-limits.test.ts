import { type AddressInfo, connect } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createTokenVerifier } from '../src/adapters/token-verifier.ts';
import { createHttpServer } from '../src/http.ts';
import { oneLine } from '../src/log.ts';
import { ISSUER, startIssuer } from './support/auth.ts';

const issuer = await startIssuer();
const server = createHttpServer({ verify: createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access' }), allowedHosts: ['127.0.0.1'] });
let url = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  issuer.close();
});

const ping = (id: number, args: unknown = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'account_ping', arguments: args } });

async function post(body: string) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${await issuer.token()}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body,
  });
  return { status: response.status, text: await response.text() };
}

test.each([
  ['a batch', JSON.stringify([ping(1), ping(2)]), 400],
  ['an array over 200 items', JSON.stringify(ping(1, { roles: Array(201).fill(1) })), 400],
  ['too many values', JSON.stringify(ping(1, { x: Array.from({ length: 100 }, () => Array(150).fill(1)) })), 400],
  ['a body over 6 MB', JSON.stringify(ping(1, { x: 'a'.repeat(6_100_000) })), 413],
  ['a long progress token', JSON.stringify({ ...ping(1), params: { name: 'account_ping', arguments: {}, _meta: { progressToken: 'x'.repeat(201) } } }), 400],
  ['broken JSON', '{"jsonrpc":', 400],
])('%s is refused with a short answer', async (_name, body, status) => {
  const response = await post(body);
  expect(response.status).toBe(status);
  expect(response.text.length).toBeLessThan(300);
});

async function sendOversized(framing: 'content-length' | 'chunked') {
  const body = 'a'.repeat(6_100_000);
  const length = framing === 'chunked' ? 'transfer-encoding: chunked' : `content-length: ${body.length}`;
  const payload = framing === 'chunked' ? `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n` : body;
  const head = `POST /mcp HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${await issuer.token()}\r\n${length}\r\n\r\n`;
  return new Promise<string>((resolve) => {
    let answer = '';
    const socket = connect(Number(new URL(url).port), '127.0.0.1', () => socket.write(head + payload));
    socket.on('data', (chunk) => { answer += chunk; });
    socket.on('error', (error) => { answer += `\n${error.message}`; });
    socket.on('close', () => resolve(answer));
  });
}

test.each(['content-length', 'chunked'] as const)('a client still sending an oversized %s body receives the refusal without a reset', async (framing) => {
  for (let round = 0; round < 15; round++) {
    const answer = await sendOversized(framing);
    expect(answer).toContain('HTTP/1.1 413');
    expect(answer).toContain('larger than');
    expect(answer).not.toMatch(/ECONNRESET|EPIPE/);
  }
}, 30_000);

test('a large but ordinary request still works', async () => {
  expect((await post(JSON.stringify(ping(1, { steps: 1, note: 'a'.repeat(1_200_000), list: Array(200).fill('x') })))).status).toBe(200);
  const client = new Client({ name: 't', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${await issuer.token()}` } } }));
  expect((await client.callTool({ name: 'account_ping', arguments: { steps: 1 } })).isError).toBeFalsy();
});

test('a full profile in escaped non-Latin text fits', async () => {
  const note = '漢'.repeat(940_000);
  const escaped = JSON.stringify(ping(1, { steps: 1, note })).replaceAll('漢', '\\u6f22');
  expect(escaped.length).toBeGreaterThan(5_600_000);
  expect((await post(escaped)).status).toBe(200);
});

test('log entries lose C1 control characters too', () => {
  expect(oneLine('a\u0085b\u009bc\nd')).toBe('a b c d');
});

test('a token cannot forge log lines', async () => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test', crit: ['x\nFORGED'], 'x\nFORGED': 1 })).toString('base64url');
  const [, payload, signature] = (await issuer.token()).split('.');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});

  await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${header}.${payload}.${signature}` } });

  const lines = log.mock.calls.map((call) => String(call[0]));
  expect(lines.some((line) => line.includes('FORGED'))).toBe(true);
  expect(lines.every((line) => !line.includes('\n'))).toBe(true);
  log.mockRestore();
});
