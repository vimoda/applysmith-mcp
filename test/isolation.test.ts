import pg from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';

// Raw SQL on purpose: these rules must hold even if application code forgets a filter.
const pool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });

async function as<T>(user: string | null, work: (query: (sql: string, values?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    if (user) await client.query("select set_config('app.user_id', $1, true)", [user]);
    const result = await work((sql, values) => client.query(sql, values));
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

const run = (user: string | null, sql: string, values?: unknown[]) => as(user, (query) => query(sql, values));
const consent = (user: string, granted: boolean) =>
  run(user, "insert into consents (user_id, purpose, policy_version, granted) values ($1, 'profile_storage', 'v1', $2)", [user, granted]);
const addProfile = async (user: string, kind: string, visibility: string) =>
  (await run(user, 'insert into profiles (owner_user_id, kind, visibility) values ($1, $2, $3) returning id', [user, kind, visibility])).rows[0].id as string;
const visibleTo = async (user: string | null) => (await run(user, "select id from profiles where owner_user_id like 'rls-%'")).rows.map((r) => r.id).sort();

const ids: Record<string, string> = {};

beforeAll(async () => {
  for (const user of ['rls-a', 'rls-b', 'rls-d']) {
    await run(user, 'insert into users (id) values ($1)', [user]);
    await consent(user, true);
  }
  ids.private = await addProfile('rls-d', 'self', 'private');
  ids.public = await addProfile('rls-a', 'self', 'public');
  ids.managed = await addProfile('rls-a', 'recruiter_managed', 'private');
});
afterAll(() => pool.end());

test('the owner sees all own profiles', async () => {
  expect(await visibleTo('rls-a')).toEqual([ids.public, ids.managed].sort());
  expect(await visibleTo('rls-d')).toEqual([ids.private, ids.public].sort());
});

test('others see only public self profiles', async () => {
  expect(await visibleTo('rls-b')).toEqual([ids.public]);
});

test('without a current user nothing is visible', async () => {
  expect(await visibleTo(null)).toEqual([]);
});

test('a recruiter-managed profile can never be public', async () => {
  await expect(addProfile('rls-a', 'recruiter_managed', 'public')).rejects.toThrow('check constraint');
  await expect(run('rls-a', "update profiles set visibility = 'public' where id = $1", [ids.managed])).rejects.toThrow('check constraint');
});

test('a recruiter-managed profile cannot be turned into a self profile', async () => {
  await expect(run('rls-a', "update profiles set kind = 'self', visibility = 'public' where id = $1", [ids.managed])).rejects.toThrow('cannot change');
});

test('others cannot change or delete rows', async () => {
  expect((await run('rls-b', "update profiles set data = '{\"x\":1}' where id = $1", [ids.public])).rowCount).toBe(0);
  expect((await run('rls-b', 'delete from profiles where id = $1', [ids.public])).rowCount).toBe(0);
  expect((await run('rls-b', "delete from users where id = 'rls-a'")).rowCount).toBe(0);
});

test('nobody can write rows in the name of someone else', async () => {
  const before = await visibleTo('rls-a');
  // The consent guard may reject first: another user's consents are invisible to it.
  await expect(run('rls-b', "insert into profiles (owner_user_id, kind) values ('rls-a', 'self')")).rejects.toThrow(/consent|row-level security/);
  expect(await visibleTo('rls-a')).toEqual(before);
  await expect(run('rls-b', "update profiles set owner_user_id = 'rls-a' where owner_user_id = 'rls-b'")).resolves.toMatchObject({ rowCount: 0 });
  await expect(run('rls-b', "insert into consents (user_id, purpose, policy_version, granted) values ('rls-a', 'profile_storage', 'v1', true)")).rejects.toThrow('row-level security');
});

test('consents are private and append-only', async () => {
  expect((await run('rls-b', "select 1 from consents where user_id = 'rls-a'")).rowCount).toBe(0);
  await expect(run('rls-a', 'update consents set granted = false')).rejects.toThrow('permission denied');
  await expect(run('rls-a', 'delete from consents')).rejects.toThrow('permission denied');
});

test('storing a profile needs consent, and revoking it unpublishes', async () => {
  await run('rls-c', "insert into users (id) values ('rls-c')");
  await expect(addProfile('rls-c', 'self', 'private')).rejects.toThrow('consent');
  await consent('rls-c', true);
  const id = await addProfile('rls-c', 'self', 'public');

  await consent('rls-c', false);

  expect((await run('rls-c', 'select visibility from profiles where id = $1', [id])).rows).toEqual([{ visibility: 'private' }]);
  await expect(run('rls-c', "update profiles set visibility = 'public' where id = $1", [id])).rejects.toThrow('consent');
  await expect(run('rls-c', "update profiles set data = '{\"x\":1}' where id = $1", [id])).rejects.toThrow('consent');
});

/** An open transaction acting for one user, so two of them can overlap. */
async function open(user: string) {
  const client = await pool.connect();
  await client.query('begin');
  await client.query("select set_config('app.user_id', $1, true)", [user]);
  return {
    query: (sql: string, values?: unknown[]) => client.query(sql, values),
    async end(command: 'commit' | 'rollback') {
      await client.query(command);
      client.release();
    },
  };
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 200));
const REVOKE = "insert into consents (user_id, purpose, policy_version, granted) values (current_setting('app.user_id'), 'profile_storage', 'v1', false)";

async function consented(user: string) {
  await run(user, 'insert into users (id) values ($1)', [user]);
  await consent(user, true);
}

test.each([
  ['publishing a profile', "update profiles set visibility = 'public' where owner_user_id = $1", 'private'],
  ['changing a public profile', "update profiles set data = '{\"x\":1}' where owner_user_id = $1", 'public'],
  ['adding a public profile', "insert into profiles (owner_user_id, kind, visibility) values ($1, 'self', 'public')", 'private'],
])('%s cannot slip past a revocation in progress', async (name, sql, initial) => {
  const user = `race-a-${name}`;
  await consented(user);
  await addProfile(user, name.startsWith('adding') ? 'recruiter_managed' : 'self', initial);
  const revoking = await open(user);
  const writing = await open(user);
  await revoking.query(REVOKE);

  const write = writing.query(sql, [user]).then(() => 'written', (error: Error) => error.message);
  await pause();
  await revoking.end('commit');
  const outcome = await write;
  await writing.end('commit');

  expect(outcome).toContain('consent');
  expect((await run(user, "select 1 from profiles where owner_user_id = $1 and visibility = 'public'", [user])).rowCount).toBe(0);
});

test.each([
  ['publishing a profile', "update profiles set visibility = 'public' where owner_user_id = $1", 'private'],
  ['changing a public profile', "update profiles set data = '{\"x\":1}' where owner_user_id = $1", 'public'],
  ['adding a public profile', "insert into profiles (owner_user_id, kind, visibility) values ($1, 'self', 'public')", 'private'],
])('a revocation that waits for %s still leaves nothing public', async (name, sql, initial) => {
  const user = `race-b-${name}`;
  await consented(user);
  await addProfile(user, name.startsWith('adding') ? 'recruiter_managed' : 'self', initial);
  const writing = await open(user);
  const revoking = await open(user);
  await writing.query(sql, [user]);

  const revocation = revoking.query(REVOKE).then(() => 'revoked', (error: Error) => error.message);
  await pause();
  await writing.end('commit');
  const outcome = await revocation;
  await revoking.end('commit');

  expect(outcome).toBe('revoked');
  expect((await run(user, "select 1 from profiles where owner_user_id = $1 and visibility = 'public'", [user])).rowCount).toBe(0);
});

test('a temporary table cannot fake a consent', async () => {
  await run('rls-temp', "insert into users (id) values ('rls-temp')");

  await expect(
    as('rls-temp', async (query) => {
      await query('create temp table consents (id int, user_id text, purpose text, granted boolean) on commit drop');
      await query("insert into consents values (1, 'rls-temp', 'profile_storage', true)");
      await query("insert into public.profiles (owner_user_id, kind) values ('rls-temp', 'self')");
    }),
  ).rejects.toThrow('consent is required');
});

test('the order and time of a consent cannot be chosen', async () => {
  await consented('rls-forge');
  for (const [column, value] of [['id', '999999'], ['recorded_at', "'2000-01-01'"]]) {
    await expect(
      run('rls-forge', `insert into consents (${column}, user_id, purpose, policy_version, granted) overriding system value values (${value}, 'rls-forge', 'profile_storage', 'v1', true)`),
    ).rejects.toThrow('permission denied');
  }
});

test('an account has at most one profile of its own', async () => {
  await consented('rls-one');
  await addProfile('rls-one', 'self', 'private');
  await expect(addProfile('rls-one', 'self', 'private')).rejects.toThrow('duplicate key');
  await addProfile('rls-one', 'recruiter_managed', 'private');
});

test('reviews belong to their owner, need consent and cannot point at another profile', async () => {
  const add = (user: string, profile: string, owner = user) =>
    run(user, "insert into profile_reviews (owner_user_id, profile_id, rubric_version, proposals) values ($1, $2, 'v', '[]')", [owner, profile]);
  await consented('rls-rev');
  const mine = await addProfile('rls-rev', 'self', 'private');
  await add('rls-rev', mine);

  expect((await run('rls-b', "select 1 from profile_reviews where owner_user_id = 'rls-rev'")).rowCount).toBe(0);
  expect((await run('rls-b', "delete from profile_reviews where owner_user_id = 'rls-rev'")).rowCount).toBe(0);
  await expect(add('rls-b', mine)).rejects.toThrow('row-level security');
  await expect(add('rls-b', ids.public)).rejects.toThrow('row-level security');
  await expect(run('rls-rev', 'update profile_reviews set proposals = \'[]\'')).rejects.toThrow('permission denied');

  await consent('rls-rev', false);
  await expect(add('rls-rev', mine)).rejects.toThrow('consent');
});
