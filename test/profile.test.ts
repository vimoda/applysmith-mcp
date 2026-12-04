import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { createAccountRepository } from '../src/adapters/postgres/accounts.ts';
import { createPool } from '../src/adapters/postgres/pool.ts';
import { createProfileRepository } from '../src/adapters/postgres/profiles.ts';
import { createTokenVerifier } from '../src/adapters/token-verifier.ts';
import { createHttpServer } from '../src/http.ts';
import { ISSUER, startIssuer } from './support/auth.ts';

const issuer = await startIssuer();
const pool = createPool(inject('appUrl'));
const server = createHttpServer({
  verify: createTokenVerifier({ issuer: ISSUER, jwksUrl: issuer.jwksUrl, scope: 'mcp:access' }),
  allowedHosts: ['127.0.0.1'],
  accounts: createAccountRepository(pool),
  profiles: createProfileRepository(pool),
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
  await pool.end();
});

async function connect(sub: string, { consent = true } = {}) {
  const client = new Client({ name: 't', version: '0' });
  const headers = { authorization: `Bearer ${await issuer.token({ sub })}` };
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  const call = async (name: string, args: Record<string, unknown> = {}, onprogress?: (p: unknown) => void) => {
    const result = await client.callTool({ name, arguments: args }, { onprogress });
    return { isError: result.isError ?? false, data: result.structuredContent as any, text: (result.content as any)[0].text as string };
  };
  if (consent) await call('account_consent', { purpose: 'profile_storage', granted: true });
  return call;
}

const ada = { basics: { name: 'Ada', label: 'Engineer' }, skills: [{ name: 'SQL' }] };

test('saving needs consent and says how to get it', async () => {
  const call = await connect('p-noconsent', { consent: false });
  const result = await call('profile_save', { profile: ada });
  expect(result.isError).toBe(true);
  expect(result.text).toContain('account_consent');
  expect((await call('profile_get')).data).toEqual({ profile: null });
});

test('save replaces the single private profile, get returns it, delete removes it', async () => {
  const call = await connect('p-crud');
  await call('profile_save', { profile: ada });
  const saved = await call('profile_save', { profile: { basics: { name: 'Ada L' } } });
  expect(saved.data).toMatchObject({ visibility: 'private', profile: { basics: { name: 'Ada L' } } });
  expect((await call('account_export')).data.profiles).toHaveLength(1);

  expect((await call('profile_delete', { confirm: 'no' })).isError).toBe(true);
  expect((await call('profile_delete', { confirm: 'DELETE' })).data).toEqual({ deleted: true });
  expect((await call('profile_get')).data).toEqual({ profile: null });
});

test.each([
  ['a protected attribute', { basics: { name: 'A', gender: 'x' } }],
  ['a birth date', { basics: { name: 'A' }, birthDate: '1990' }],
  ['a photo', { basics: { name: 'A', image: 'https://x.test/a.png' } }],
  ['no name', { basics: {} }],
  ['a bad date', { basics: { name: 'A' }, work: [{ name: 'a', position: 'b', startDate: '13/2020' }] }],
  ['too much text', { basics: { name: 'A', summary: 'x'.repeat(5001) } }],
  ['a script url', { basics: { name: 'A', url: 'javascript:alert(1)' } }],
])('a profile with %s is rejected', async (_name, profile) => {
  const call = await connect('p-invalid');
  expect((await call('profile_save', { profile })).isError).toBe(true);
});

test('others never see my profile or reviews', async () => {
  const mine = await connect('p-mine');
  await mine('profile_save', { profile: ada });
  await mine('profile_review_save', { proposals: [{ section: 'headline', current: 'Engineer', proposed: 'Data engineer' }] });
  const other = await connect('p-other');

  expect((await other('profile_get')).data).toEqual({ profile: null });
  expect((await other('profile_review_get')).data.review).toBeNull();
  expect((await other('account_export')).data).toMatchObject({ profiles: [], reviews: [] });
});

test('import previews with progress and writes nothing', async () => {
  const call = await connect('p-import');
  await call('profile_save', { profile: ada });
  const progress: unknown[] = [];

  const result = await call(
    'profile_import_csv',
    { files: [{ file: 'Skills.csv', content: 'Name\nGo' }, { file: 'Languages.csv', content: 'Name,Proficiency\nSpanish,Native' }] },
    (p) => progress.push(p),
  );

  expect(result.data.preview).toEqual({ skills: [{ name: 'Go' }], languages: [{ language: 'Spanish', fluency: 'Native' }] });
  expect(result.data.differences.skills).toEqual({ added: [{ name: 'Go' }], removed: [{ name: 'SQL' }], changed: [] });
  expect(progress).toHaveLength(2);
  expect((await call('profile_get')).data.profile).toEqual(ada);
});

test('import rejects other files without echoing them', async () => {
  const call = await connect('p-reject');
  for (const files of [[{ file: 'Skills.csv', content: 'Name\nsecret-body' }, { file: 'Skills.csv', content: 'Name\nb' }], [{ file: 'messages.csv', content: 'secret-body' }], [{ file: 'Skills.csv', content: 'FROM,CONTENT\nx,secret-body' }]]) {
    const result = await call('profile_import_csv', { files });
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('secret-body');
  }
});

test('review returns rubric and findings; saved proposals come back with the current profile', async () => {
  const call = await connect('p-review');
  expect((await call('profile_review')).isError).toBe(true);
  await call('profile_save', { profile: ada });

  const review = (await call('profile_review')).data;
  expect(review.rubric.sections.map((s: any) => s.section)).toEqual(expect.arrayContaining(['photo', 'banner', 'headline']));
  expect(review.findings.length).toBeGreaterThan(0);

  const proposals = [{ section: 'headline', current: 'Engineer', proposed: 'Data engineer' }];
  await call('profile_review_save', { proposals });
  await call('profile_save', { profile: { ...ada, basics: { name: 'Ada', label: 'Data engineer' } } });

  const stored = (await call('profile_review_get')).data;
  expect(stored.review.proposals).toEqual(proposals);
  expect(stored.profile.basics.label).toBe('Data engineer');
  expect((await call('account_export')).data.reviews).toHaveLength(1);

  await call('account_delete', { confirm: 'DELETE' });
  expect((await call('account_export')).data).toMatchObject({ profiles: [], reviews: [] });
});

test('only the latest 20 reviews are kept, also under concurrent saves', async () => {
  const call = await connect('p-cap');
  await call('profile_save', { profile: ada });
  const save = (n: number) => call('profile_review_save', { proposals: [{ section: 'headline', current: 'a', proposed: `v${n}` }] });

  for (let n = 1; n <= 22; n++) await save(n);
  const kept = (await call('account_export')).data.reviews.map((r: any) => r.proposals[0].proposed);
  expect(kept).toHaveLength(20);
  expect(kept[0]).toBe('v3');
  expect(kept.at(-1)).toBe('v22');

  await Promise.all([23, 24, 25, 26, 27].map(save));
  expect((await call('account_export')).data.reviews).toHaveLength(20);
});
