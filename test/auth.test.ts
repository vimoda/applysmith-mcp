import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTokenVerifier } from '../src/adapters/token-verifier.ts';
import { createHttpServer } from '../src/http.ts';
import { ISSUER, startIssuer } from './support/auth.ts';

let issuer: Awaited<ReturnType<typeof startIssuer>>;
let server: ReturnType<typeof createHttpServer>;
let port = 0;

beforeAll(async () => {
  issuer = await startIssuer();
  server = createHttpServer({
    verify: createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access' }),
    allowedHosts: ['127.0.0.1', 'applysmith'],
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  issuer.close();
});

const initialize = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
});

function send(path: string, headers: Record<string, string> = {}, method = 'POST') {
  return new Promise<{ status: number; challenge?: string }>((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode!, challenge: res.headers['www-authenticate'] });
      },
    );
    req.on('error', reject);
    req.end(method === 'POST' ? initialize : undefined);
  });
}

const bearer = async (...args: Parameters<typeof issuer.token>) => ({ authorization: `Bearer ${await issuer.token(...args)}` });

test('a valid token reaches /mcp', async () => {
  expect((await send('/mcp', await bearer())).status).toBe(200);
});

test.each([
  ['no header', async () => ({})],
  ['not bearer', async () => ({ authorization: 'Basic abc' })],
  ['garbage', async () => ({ authorization: 'Bearer abc' })],
  ['wrong issuer', () => bearer({}, { issuer: 'https://other.test' })],
  ['expired', () => bearer({}, { expiresIn: '-1m' })],
  ['wrong scope', () => bearer({ scope: 'email' })],
  ['no subject', () => bearer({ sub: undefined })],
  ['blank subject', () => bearer({ sub: '  ' })],
  ['foreign key', async () => ({ authorization: `Bearer ${await (await startIssuer()).token()}` })],
] as [string, () => Promise<Record<string, string>>][])('%s gets 401', async (_name, headers) => {
  const response = await send('/mcp', await headers());
  expect(response.status).toBe(401);
  expect(response.challenge).toContain('Bearer');
});

test('/health needs no token', async () => {
  expect((await send('/health', {}, 'GET')).status).toBe(200);
});

test.each([
  ['applysmith:8000', 200],
  ['evil.example', 403],
  ['127.0.0.1.evil.example', 403],
  ['a b/@:', 403],
])('host %s gets %i', async (host, status) => {
  expect((await send('/health', { host }, 'GET')).status).toBe(status);
});

const serve = async (verify: ReturnType<typeof createTokenVerifier>) => {
  const other = createHttpServer({ verify, allowedHosts: ['127.0.0.1'] });
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  return {
    post: (token: string) =>
      fetch(`http://127.0.0.1:${(other.address() as AddressInfo).port}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: initialize,
      }),
    close: () => {
      other.closeAllConnections();
      other.close();
    },
  };
};

test('with an audience configured, only tokens meant for this server pass', async () => {
  const app = await serve(createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access', audience: 'https://applysmith.test' }));

  expect((await app.post(await issuer.token({ aud: 'https://applysmith.test' }))).status).toBe(200);
  expect((await app.post(await issuer.token({ aud: ['x', 'https://applysmith.test'] }))).status).toBe(200);
  expect((await app.post(await issuer.token({ aud: 'https://other.test' }))).status).toBe(401);
  expect((await app.post(await issuer.token())).status).toBe(401);
  app.close();
});

test.each([
  ['unreachable', undefined],
  ['failing', 500],
])('an %s key server is a temporary error, not a bad token', async (_name, status) => {
  const keys = createServer((_req, res) => res.writeHead(status ?? 200).end('nope'));
  await new Promise<void>((resolve) => keys.listen(0, '127.0.0.1', resolve));
  const jwksUrl = `http://127.0.0.1:${(keys.address() as AddressInfo).port}/jwks.json`;
  if (!status) await new Promise((resolve) => keys.close(resolve));
  const app = await serve(createTokenVerifier({ issuer: ISSUER, jwksUrl, scope: 'mcp:access' }));

  const response = await app.post(await issuer.token());

  expect(response.status).toBe(503);
  expect(response.headers.get('retry-after')).toBe('30');
  app.close();
  keys.close();
});

test('an unknown signing key is still a bad token', async () => {
  const { privateKey } = await generateKeyPair('RS256');
  const token = await new SignJWT({ sub: 'x', scope: 'mcp:access' }).setProtectedHeader({ alg: 'RS256', kid: 'unknown' }).setIssuer(ISSUER).setExpirationTime('5m').sign(privateKey);
  const app = await serve(createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access' }));

  expect((await app.post(token)).status).toBe(401);
  app.close();
});
