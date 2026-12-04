import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, test } from 'vitest';
import { openStorage } from '../src/adapters/storage.ts';
import { OutdatedConsent } from '../src/domain/account.ts';
import { ConsentRequired, NoProfile } from '../src/domain/profile.ts';
import { openTestStorage, sqlite } from './support/storage.ts';

const storage = openTestStorage();
const { accounts, profiles } = storage;
afterAll(() => storage.close());

const grant = (user: string, replaces?: number) => accounts.recordConsent(user, 'profile_storage', true, replaces);
const revoke = (user: string) => accounts.recordConsent(user, 'profile_storage', false);
const proposal = (n: number) => [{ section: 'headline' as const, current: 'a', proposed: `v${n}` }];
const ada = { basics: { name: 'Ada' } };

test('the account is created on first use, with sorted unique roles', async () => {
  expect(await accounts.get('st-new')).toEqual({ id: 'st-new', roles: [], consents: {} });
  expect((await accounts.setRoles('st-new', ['recruiter', 'candidate', 'recruiter'])).roles).toEqual(['candidate', 'recruiter']);
});

test('consent keeps its history; a late grant cannot undo a revocation', async () => {
  const first = (await grant('st-consent')).consents.profile_storage!;
  await grant('st-consent');
  const revoked = (await revoke('st-consent')).consents.profile_storage!;
  await expect(grant('st-consent')).rejects.toThrow(OutdatedConsent);
  await expect(grant('st-consent', first.id)).rejects.toThrow(OutdatedConsent);
  await grant('st-consent', revoked.id);

  const history = (await accounts.export('st-consent')).consents;
  expect(history.map((consent) => consent.granted)).toEqual([true, false, true]);
  expect(Number.isNaN(Date.parse(history[0]!.recordedAt))).toBe(false);
});

test('saving a profile or a review needs consent, also to save the same data again', async () => {
  await expect(profiles.save('st-need', ada)).rejects.toThrow(ConsentRequired);
  await grant('st-need');
  await profiles.save('st-need', ada);
  await revoke('st-need');
  await expect(profiles.save('st-need', ada)).rejects.toThrow(ConsentRequired);
  await expect(profiles.saveReview('st-need', 'r1', proposal(1))).rejects.toThrow(ConsentRequired);
  expect((await profiles.get('st-need'))!.profile).toEqual(ada);
});

test('there is one private profile of one own, replaced on save and removed on delete', async () => {
  await grant('st-one');
  const first = await profiles.save('st-one', ada);
  expect(first.visibility).toBe('private');
  await profiles.save('st-one', { basics: { name: 'Grace' } });
  expect((await accounts.export('st-one')).profiles.map((p) => p.data)).toEqual([{ basics: { name: 'Grace' } }]);
  expect(await profiles.delete('st-one')).toBe(true);
  expect(await profiles.delete('st-one')).toBe(false);
  expect(await profiles.get('st-one')).toBeNull();
});

test('reviews need a profile and only the latest 20 are kept', async () => {
  await grant('st-rev');
  await expect(profiles.saveReview('st-rev', 'r1', proposal(0))).rejects.toThrow(NoProfile);
  await profiles.save('st-rev', ada);
  for (let n = 1; n <= 22; n++) await profiles.saveReview('st-rev', 'r1', proposal(n));
  const kept = (await accounts.export('st-rev')).reviews.map((review) => review.proposals[0]!.proposed);
  expect([kept.length, kept[0], kept.at(-1)]).toEqual([20, 'v3', 'v22']);
  expect((await profiles.latestReview('st-rev'))!.proposals[0]!.proposed).toBe('v22');
  await profiles.delete('st-rev');
  expect(await profiles.latestReview('st-rev')).toBeNull();
});

test('nobody reads, changes or deletes the data of someone else', async () => {
  await grant('st-owner');
  await profiles.save('st-owner', ada);
  await profiles.saveReview('st-owner', 'r1', proposal(1));
  await grant('st-other');

  expect(await profiles.get('st-other')).toBeNull();
  expect(await profiles.latestReview('st-other')).toBeNull();
  expect(await profiles.delete('st-other')).toBe(false);
  const exported = await accounts.export('st-other');
  expect([exported.profiles, exported.reviews, exported.consents.length]).toEqual([[], [], 1]);
  await accounts.delete('st-other');
  expect((await profiles.get('st-owner'))!.profile).toEqual(ada);
});

test('deleting the account removes everything of that account', async () => {
  await grant('st-gone');
  await profiles.save('st-gone', ada);
  await profiles.saveReview('st-gone', 'r1', proposal(1));
  await accounts.delete('st-gone');
  const after = await accounts.export('st-gone');
  expect([after.consents, after.profiles, after.reviews]).toEqual([[], [], []]);
});

describe.runIf(sqlite)('the SQLite file', () => {
  // Raw SQL on purpose: these rules must hold even if application code forgets a check.
  const raw = () => {
    const db = new DatabaseSync(storage.path!);
    db.exec('pragma foreign_keys = on');
    return db;
  };
  const addProfile = (db: DatabaseSync, id: string, owner: string, kind: string, visibility: string) =>
    db.prepare('insert into profiles (id, owner_user_id, kind, visibility) values (?, ?, ?, ?)').run(id, owner, kind, visibility);

  test('is readable by its owner only', () => {
    expect(statSync(storage.path!).mode & 0o777).toBe(0o600);
  });

  test('enforces consent, privacy of recruiter profiles and fixed ownership', async () => {
    await accounts.get('raw-a');
    await accounts.get('raw-b');
    const db = raw();
    expect(() => addProfile(db, 'p0', 'raw-a', 'self', 'private')).toThrow('consent is required');
    await grant('raw-a');
    await grant('raw-b');
    expect(() => addProfile(db, 'p1', 'raw-a', 'recruiter_managed', 'public')).toThrow('CHECK constraint');
    addProfile(db, 'p2', 'raw-a', 'recruiter_managed', 'private');
    addProfile(db, 'p3', 'raw-a', 'self', 'public');
    expect(() => db.exec("update profiles set visibility = 'public' where id = 'p2'")).toThrow('CHECK constraint');
    expect(() => db.exec("update profiles set kind = 'self' where id = 'p2'")).toThrow('cannot change');
    expect(() => db.exec("update profiles set owner_user_id = 'raw-b' where id = 'p3'")).toThrow('cannot change');
    expect(() => addProfile(db, 'p4', 'raw-a', 'self', 'private')).toThrow('UNIQUE constraint');
    const review = db.prepare("insert into profile_reviews (owner_user_id, profile_id, rubric_version, proposals) values (?, ?, 'v', '[]')");
    expect(() => review.run('raw-b', 'p3')).toThrow('belong');
    review.run('raw-a', 'p3');
    expect(() => db.exec('update profile_reviews set rubric_version = 0')).toThrow('cannot be edited');
    expect(() => db.exec('update consents set granted = 0')).toThrow('cannot be edited');
    expect(() => db.exec("update users set roles = '[\"admin\"]'")).toThrow('unknown role');

    await revoke('raw-a');
    expect(db.prepare("select visibility from profiles where id = 'p3'").get()).toMatchObject({ visibility: 'private' });
    expect(() => db.exec("update profiles set visibility = 'public' where id = 'p3'")).toThrow('consent is required');
    expect(() => db.exec("update profiles set data = '{\"x\":1}' where id = 'p3'")).toThrow('consent is required');
    db.close();
  });

  test('keeps its data when opened again', async () => {
    await grant('raw-keep');
    await profiles.save('raw-keep', ada);
    const again = openStorage(`sqlite:${storage.path}`);
    expect((await again.profiles.get('raw-keep'))!.profile).toEqual(ada);
    await again.close();
  });
});
