import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pg from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { createAccountRepository } from '../src/adapters/postgres/accounts.ts';
import { createPool } from '../src/adapters/postgres/pool.ts';
import { createTokenVerifier } from '../src/adapters/token-verifier.ts';
import { createHttpServer } from '../src/http.ts';
import { ISSUER, startIssuer } from './support/auth.ts';

const issuer = await startIssuer();
const pool = new pg.Pool({ connectionString: inject('appUrl') });
const admin = new pg.Pool({ connectionString: inject('adminUrl') });
const server = createHttpServer({
  verify: createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access' }),
  allowedHosts: ['127.0.0.1'],
  accounts: createAccountRepository(pool),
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
  await Promise.all([pool.end(), admin.end()]);
});

async function connect(sub: string) {
  const client = new Client({ name: 't', version: '0' });
  const headers = { authorization: `Bearer ${await issuer.token({ sub, email: `${sub}@example.test` })}` };
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError ?? false, data: result.structuredContent as any, text: (result.content as any)[0].text as string };
  };
}

const rowsOf = async (sub: string) =>
  (await admin.query('select (select count(*) from users where id = $1) + (select count(*) from profiles where owner_user_id = $1) + (select count(*) from consents where user_id = $1) as n', [sub])).rows[0].n;

test('the account is created on first use with only the subject', async () => {
  const call = await connect('acc-new');
  expect(await rowsOf('acc-new')).toBe('0');

  expect((await call('account_get')).data).toEqual({ id: 'acc-new', roles: [], consents: {} });

  const stored = (await admin.query("select * from users where id = 'acc-new'")).rows[0];
  expect(Object.keys(stored).sort()).toEqual(['created_at', 'id', 'roles']);
});

test('one person may hold both roles; unknown or empty roles are rejected', async () => {
  const call = await connect('acc-roles');

  await call('account_set_roles', { roles: ['recruiter', 'candidate', 'recruiter'] });

  expect((await call('account_get')).data.roles).toEqual(['candidate', 'recruiter']);
  expect((await call('account_set_roles', { roles: ['admin'] })).isError).toBe(true);
  expect((await call('account_set_roles', { roles: [] })).isError).toBe(true);
});

test('consent keeps its history and reports the latest decision', async () => {
  const call = await connect('acc-consent');

  await call('account_consent', { purpose: 'profile_storage', granted: true });
  await call('account_consent', { purpose: 'profile_storage', granted: false });

  expect((await call('account_get')).data.consents.profile_storage).toMatchObject({ granted: false });
  expect((await call('account_export')).data.consents.map((c: any) => c.granted)).toEqual([true, false]);
});

test('export holds own data only, even when others have public profiles', async () => {
  const other = await connect('acc-other');
  await other('account_consent', { purpose: 'profile_storage', granted: true });
  await admin.query("insert into profiles (owner_user_id, kind, visibility) values ('acc-other', 'self', 'public')");
  const call = await connect('acc-export');
  await call('account_consent', { purpose: 'profile_storage', granted: true });
  await admin.query("insert into profiles (owner_user_id, kind, data) values ('acc-export', 'recruiter_managed', '{\"name\":\"x\"}')");

  const { data } = await call('account_export');

  expect(data.account.id).toBe('acc-export');
  expect(data.profiles).toEqual([expect.objectContaining({ kind: 'recruiter_managed', visibility: 'private', data: { name: 'x' } })]);
  expect(data.consents).toHaveLength(1);
});

test('delete needs the exact confirmation and removes only own data', async () => {
  const keep = await connect('acc-keep');
  await keep('account_get');
  const call = await connect('acc-delete');
  await call('account_consent', { purpose: 'profile_storage', granted: true });
  await admin.query("insert into profiles (owner_user_id, kind) values ('acc-delete', 'recruiter_managed')");

  expect((await call('account_delete', { confirm: 'yes' })).isError).toBe(true);
  expect((await call('account_delete')).isError).toBe(true);
  expect(await rowsOf('acc-delete')).toBe('3');

  expect((await call('account_delete', { confirm: 'DELETE' })).isError).toBe(false);

  expect(await rowsOf('acc-delete')).toBe('0');
  expect(await rowsOf('acc-keep')).toBe('1');
});

test('database failures are reported without internal details', async () => {
  const broken = new pg.Pool({ connectionString: 'postgres://u:secret@127.0.0.1:1/app' });
  const repository = createAccountRepository(broken);
  const down = createHttpServer({ verify: async () => ({ subject: 'x', scopes: [] }), allowedHosts: ['127.0.0.1'], accounts: repository });
  await new Promise<void>((resolve) => down.listen(0, '127.0.0.1', resolve));
  const client = new Client({ name: 't', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(down.address() as AddressInfo).port}/mcp`)));

  const result = await client.callTool({ name: 'account_get', arguments: {} });

  expect(result.isError).toBe(true);
  expect(result.content).toEqual([{ type: 'text', text: 'The account service is unavailable. Try again later.' }]);
  down.closeAllConnections();
  down.close();
  await broken.end();
});

test('losing the database mid-request fails that request only', async () => {
  const repository = createAccountRepository(pool);
  await repository.get('acc-drop');
  const locker = await admin.connect();
  await locker.query('begin; lock table profiles');

  const pending = repository.export('acc-drop').then(() => 'ok', () => 'failed');
  let killed = 0;
  while (!killed) {
    killed = (await admin.query("select pg_terminate_backend(pid) from pg_stat_activity where usename = 'applysmith_app' and wait_event_type = 'Lock' and query like 'select id, kind, visibility%'")).rowCount!;
  }

  expect(await pending).toBe('failed');
  await locker.query('rollback');
  locker.release();
  expect((await repository.get('acc-drop')).id).toBe('acc-drop');
});

test('repeating a decision adds nothing, and a late retry cannot undo a revocation', async () => {
  const call = await connect('acc-retry');
  const grant = (extra = {}) => call('account_consent', { purpose: 'profile_storage', granted: true, ...extra });
  const revoke = () => call('account_consent', { purpose: 'profile_storage', granted: false });
  const history = async () => (await call('account_export')).data.consents.map((c: any) => c.granted);

  await grant();
  await grant();
  expect(await history()).toEqual([true]);

  const revoked = (await revoke()).data.consents.profile_storage;
  await revoke();
  const late = await grant();
  expect(late.isError).toBe(true);
  expect(late.text).toContain('replaces');
  expect(await history()).toEqual([true, false]);

  expect((await grant({ replaces: revoked.id })).data.consents.profile_storage.granted).toBe(true);
  await revoke();
  expect((await grant({ replaces: revoked.id })).isError).toBe(true);
  expect(await history()).toEqual([true, false, true, false]);
});

test('concurrent identical grants record one decision', async () => {
  const repository = createAccountRepository(pool);
  await repository.get('acc-burst');

  await Promise.all(Array.from({ length: 5 }, () => repository.recordConsent('acc-burst', 'profile_storage', true)));

  expect((await repository.export('acc-burst')).consents).toHaveLength(1);
});

test('a stuck statement fails in time and the next request works', async () => {
  const limited = createPool(inject('appUrl'), 300);
  const repository = createAccountRepository(limited);
  await repository.get('acc-slow');
  const locker = await admin.connect();
  await locker.query('begin; lock table profiles');

  await expect(repository.export('acc-slow')).rejects.toThrow('timeout');

  await locker.query('rollback');
  locker.release();
  expect((await repository.export('acc-slow')).account.id).toBe('acc-slow');
  await limited.end();
});
