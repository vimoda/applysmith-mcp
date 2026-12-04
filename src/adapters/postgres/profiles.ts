import type pg from 'pg';
import { ConsentRequired, NoProfile, type ProfileRepository, type Review, type StoredProfile } from '../../domain/profile.ts';
import { userTransactions } from './as-user.ts';

const toStored = (row: pg.QueryResultRow): StoredProfile => ({ profile: row.data, visibility: row.visibility, updatedAt: row.updated_at.toISOString() });
const toReview = (row: pg.QueryResultRow): Review => ({ rubricVersion: row.rubric_version, proposals: row.proposals, createdAt: row.created_at.toISOString() });

export async function reviewsOf(client: pg.PoolClient, subject: string): Promise<Review[]> {
  const { rows } = await client.query('select rubric_version, proposals, created_at from profile_reviews where owner_user_id = $1 order by id', [subject]);
  return rows.map(toReview);
}

const KEPT_REVIEWS = 20;

// Filter by owner everywhere: row-level security also lets a user read other people's public profiles.
const OWN = "owner_user_id = $1 and kind = 'self'";

export function createProfileRepository(pool: pg.Pool): ProfileRepository {
  const asUser = userTransactions(pool);

  /** The database is what enforces consent; this only names its refusal. */
  const consented = <T>(work: Promise<T>) =>
    work.catch((error: Error) => {
      throw error.message.includes('consent is required') ? new ConsentRequired() : error;
    });

  return {
    get: (subject) =>
      asUser(subject, async (client) => {
        const { rows } = await client.query(`select data, visibility, updated_at from profiles where ${OWN}`, [subject]);
        return rows[0] ? toStored(rows[0]) : null;
      }),

    save: (subject, profile) =>
      consented(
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

    delete: (subject) => asUser(subject, async (client) => (await client.query(`delete from profiles where ${OWN}`, [subject])).rowCount! > 0),

    saveReview: (subject, rubricVersion, proposals) =>
      consented(
        asUser(subject, async (client) => {
          const { rows } = await client.query(
            `insert into profile_reviews (owner_user_id, profile_id, rubric_version, proposals)
             select $1, id, $2, $3 from profiles where ${OWN}
             returning rubric_version, proposals, created_at`,
            [subject, rubricVersion, JSON.stringify(proposals)],
          );
          if (!rows[0]) throw new NoProfile();
          // The insert holds the user's consent lock, so concurrent saves cannot both skip the trim.
          await client.query(
            `delete from profile_reviews where owner_user_id = $1 and id not in
               (select id from profile_reviews where owner_user_id = $1 order by id desc limit $2)`,
            [subject, KEPT_REVIEWS],
          );
          return toReview(rows[0]);
        }),
      ),

    latestReview: (subject) => asUser(subject, async (client) => (await reviewsOf(client, subject)).at(-1) ?? null),
  };
}
