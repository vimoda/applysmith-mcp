import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTokenVerifier } from '../src/adapters/token-verifier.ts';
import { createHttpServer } from '../src/http.ts';
import { ISSUER, startIssuer } from './support/auth.ts';
import { openTestStorage } from './support/storage.ts';

// The account tools as a client sees them, on whichever storage the project runs.
const issuer = await startIssuer();
const storage = openTestStorage();
const server = createHttpServer({
  verify: createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access' }),
  allowedHosts: ['127.0.0.1'],
  accounts: storage.accounts,
  profiles: storage.profiles,
});
let url: URL;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  issuer.close();
  await storage.close();
});

async function connect(sub: string) {
  const client = new Client({ name: 't', version: '0' });
  const headers = { authorization: `Bearer ${await issuer.token({ sub })}` };
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError ?? false, data: result.structuredContent as any, text: (result.content as any)[0].text as string };
  };
}

test('roles, consent, export and delete behave the same through the tools', async () => {
  const call = await connect('tools-a');
  expect((await call('account_get')).data).toEqual({ id: 'tools-a', roles: [], consents: {} });
  expect((await call('account_set_roles', { roles: ['recruiter', 'candidate', 'recruiter'] })).data.roles).toEqual(['candidate', 'recruiter']);

  await call('account_consent', { purpose: 'profile_storage', granted: true });
  const revoked = (await call('account_consent', { purpose: 'profile_storage', granted: false })).data.consents.profile_storage;
  const late = await call('account_consent', { purpose: 'profile_storage', granted: true });
  expect([late.isError, late.text]).toEqual([true, expect.stringContaining(`replaces: ${revoked.id}`)]);

  const exported = (await call('account_export')).data;
  expect(exported.account.roles).toEqual(['candidate', 'recruiter']);
  expect(exported.consents.map((consent: any) => consent.granted)).toEqual([true, false]);

  expect((await call('account_delete', { confirm: 'delete' })).isError).toBe(true);
  expect((await call('account_delete', { confirm: 'DELETE' })).data).toEqual({ deleted: true });
  expect((await call('account_get')).data).toEqual({ id: 'tools-a', roles: [], consents: {} });
});
