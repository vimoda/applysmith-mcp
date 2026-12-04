import type { DatabaseSync } from 'node:sqlite';
import { type Account, type AccountRepository, type Consent, needsRecord, POLICY_VERSION, type Purpose, type Role } from '../../domain/account.ts';
import { userTransactions } from './database.ts';
import { reviewsOf } from './profiles.ts';

// No row-level security here: every statement names the owner.
export function createAccountRepository(db: DatabaseSync): AccountRepository {
  const asUser = userTransactions(db);

  const consentsOf = (subject: string): Consent[] =>
    db
      .prepare('select id, purpose, policy_version, granted, recorded_at from consents where user_id = ? order by id')
      .all(subject)
      .map((row) => ({ id: Number(row.id), purpose: row.purpose as Purpose, policyVersion: String(row.policy_version), granted: row.granted === 1, recordedAt: String(row.recorded_at) }));

  function userOf(subject: string) {
    const row = db.prepare('select id, roles, created_at from users where id = ?').get(subject)!;
    return { id: String(row.id), roles: JSON.parse(String(row.roles)) as Role[], createdAt: String(row.created_at) };
  }

  function accountOf(subject: string): Account {
    const { id, roles } = userOf(subject);
    const consents: Account['consents'] = {};
    for (const { purpose, ...decision } of consentsOf(subject)) consents[purpose] = decision;
    return { id, roles, consents };
  }

  return {
    get: (subject) => asUser(subject, () => accountOf(subject)),

    setRoles: (subject, roles) =>
      asUser(subject, () => {
        db.prepare('update users set roles = ? where id = ?').run(JSON.stringify([...new Set(roles)].sort()), subject);
        return accountOf(subject);
      }),

    recordConsent: (subject, purpose, granted, replaces) =>
      asUser(subject, () => {
        const latest = consentsOf(subject).findLast((consent) => consent.purpose === purpose);
        if (needsRecord(latest, granted, replaces)) {
          db.prepare('insert into consents (user_id, purpose, policy_version, granted) values (?, ?, ?, ?)').run(subject, purpose, POLICY_VERSION, granted ? 1 : 0);
        }
        return accountOf(subject);
      }),

    export: (subject) =>
      asUser(subject, () => ({
        account: userOf(subject),
        consents: consentsOf(subject),
        reviews: reviewsOf(db, subject),
        profiles: db
          .prepare('select id, kind, visibility, data, created_at from profiles where owner_user_id = ? order by created_at, rowid')
          .all(subject)
          .map((row) => ({ id: String(row.id), kind: String(row.kind), visibility: String(row.visibility), data: JSON.parse(String(row.data)), createdAt: String(row.created_at) })),
      })),

    delete: (subject) =>
      asUser(subject, () => {
        db.prepare('delete from users where id = ?').run(subject);
      }),
  };
}
