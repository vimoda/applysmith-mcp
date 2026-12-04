import type pg from 'pg';
import { ConsentRequired, NoProfile, type ProfileRepository, type Review, type StoredProfile } from '../../domain/profile.ts';
import { createAccountTransactions } from './as-user.ts';

const toStored = (row: pg.QueryResultRow): StoredProfile => ({ profile: row.data, visibility: row.visibility, updatedAt: row.updated_at.toISOString() });
const toReview = (row: pg.QueryResultRow): Review => ({ rubricVersion: row.rubric_version, proposals: row.proposals, createdAt: row.created_at.toISOString() });

export async function reviewsOf(client: pg.PoolClient, subject: string): Promise<Review[]> {
  const { rows } = await client.query('select rubric_version, proposals, created_at from profile_reviews where owner_user_id = $1 order by id', [subject]);
  return rows.map(toReview);
}

const KEPT_REVIEWS = 20;

const OWN_SELF_PROFILE = "owner_user_id = $1 and kind = 'self'";

async function trimReviewsWhileHoldingConsentLock(client: pg.PoolClient, subject: string) {
  await client.query(
    `delete from profile_reviews where owner_user_id = $1 and id not in
       (select id from profile_reviews where owner_user_id = $1 order by id desc limit $2)`,
    [subject, KEPT_REVIEWS],
  );
}

export function createProfileRepository(pool: pg.Pool): ProfileRepository {
  const asUser = createAccountTransactions(pool);

  const namingConsentRefusal = <T>(work: Promise<T>) =>
    work.catch((error: Error) => {
      throw error.message.includes('consent is required') ? new ConsentRequired() : error;
    });

  return {
    get: (subject) =>
      asUser(subject, async (client) => {
        const { rows } = await client.query(`select data, visibility, updated_at from profiles where ${OWN_SELF_PROFILE}`, [subject]);
        return rows[0] ? toStored(rows[0]) : null;
      }),

    save: (subject, profile) =>
      namingConsentRefusal(
        asUser(subject, async (client) => {
          const { rows } = await client.query(
            `insert into profiles (owner_user_id, kind, data) values ($1, 'self', $2)
             on conflict (owner_user_id) where kind = 'self' do update set data = excluded.data, updated_at = now()
             returning data, visibility, updated_at`,
            [subject, JSON.stringify(profile)],
          );
          return toStored(rows[0]);
        }),
      ),

    delete: (subject) => asUser(subject, async (client) => (await client.query(`delete from profiles where ${OWN_SELF_PROFILE}`, [subject])).rowCount! > 0),

    saveReview: (subject, rubricVersion, proposals) =>
      namingConsentRefusal(
        asUser(subject, async (client) => {
          const { rows } = await client.query(
            `insert into profile_reviews (owner_user_id, profile_id, rubric_version, proposals)
             select $1, id, $2, $3 from profiles where ${OWN_SELF_PROFILE}
             returning rubric_version, proposals, created_at`,
            [subject, rubricVersion, JSON.stringify(proposals)],
          );
          if (!rows[0]) throw new NoProfile();
          await trimReviewsWhileHoldingConsentLock(client, subject);
          return toReview(rows[0]);
        }),
      ),

    latestReview: (subject) => asUser(subject, async (client) => (await reviewsOf(client, subject)).at(-1) ?? null),
  };
}
