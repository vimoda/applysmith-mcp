import type pg from 'pg';
import { createSubjectTransactions } from './as-user.ts';
import { reviewsOf } from './profiles.ts';
import { type Account, type AccountExport, type AccountRepository, type Consent, needsRecord, POLICY_VERSION, type Role } from '../../domain/account.ts';

export function createAccountRepository(pool: pg.Pool): AccountRepository {
  const asUser = createSubjectTransactions(pool);

  async function consentsOf(client: pg.PoolClient, subject: string): Promise<Consent[]> {
    const { rows } = await client.query('select id, purpose, policy_version, granted, recorded_at from consents where user_id = $1 order by id', [subject]);
    return rows.map((row) => ({ id: Number(row.id), purpose: row.purpose, policyVersion: row.policy_version, granted: row.granted, recordedAt: row.recorded_at.toISOString() }));
  }

  async function userOf(client: pg.PoolClient, subject: string) {
    const { rows } = await client.query('select id, roles, created_at from users where id = $1', [subject]);
    return { id: rows[0].id as string, roles: rows[0].roles as Role[], createdAt: rows[0].created_at.toISOString() as string };
  }

  async function accountOf(client: pg.PoolClient, subject: string): Promise<Account> {
    const { id, roles } = await userOf(client, subject);
    const consents: Account['consents'] = {};
    for (const { purpose, ...decision } of await consentsOf(client, subject)) consents[purpose] = decision;
    return { id, roles, consents };
  }

  const lockConsentUntilCommit = (client: pg.PoolClient, subject: string) => client.query('select lock_consent($1)', [subject]);

  async function profilesOwnedBy(client: pg.PoolClient, subject: string): Promise<AccountExport['profiles']> {
    const { rows } = await client.query('select id, kind, visibility, data, created_at from profiles where owner_user_id = $1 order by created_at', [subject]);
    return rows.map(({ created_at, ...row }) => ({ ...(row as Omit<AccountExport['profiles'][number], 'createdAt'>), createdAt: created_at.toISOString() }));
  }

  return {
    get: (subject) => asUser(subject, (client) => accountOf(client, subject)),

    setRoles: (subject, roles) =>
      asUser(subject, async (client) => {
        await client.query('update users set roles = $2 where id = $1', [subject, [...new Set(roles)].sort()]);
        return accountOf(client, subject);
      }),

    recordConsent: (subject, purpose, granted, replaces) =>
      asUser(subject, async (client) => {
        await lockConsentUntilCommit(client, subject);
        const latest = (await consentsOf(client, subject)).findLast((consent) => consent.purpose === purpose);
        if (!needsRecord(latest, granted, replaces)) return accountOf(client, subject);
        await client.query('insert into consents (user_id, purpose, policy_version, granted) values ($1, $2, $3, $4)', [subject, purpose, POLICY_VERSION, granted]);
        return accountOf(client, subject);
      }),

    export: (subject) =>
      asUser(subject, async (client): Promise<AccountExport> => ({
        account: await userOf(client, subject),
        consents: await consentsOf(client, subject),
        reviews: await reviewsOf(client, subject),
        profiles: await profilesOwnedBy(client, subject),
      })),

    delete: (subject) =>
      asUser(subject, async (client) => {
        await client.query('delete from users where id = $1', [subject]);
      }),
  };
}
