import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { ConsentRequired, NoProfile, type ProfileRepository, type Review, type StoredProfile } from '../../domain/profile.ts';
import { rejectTextPostgresCannotStore, createAccountTransactions } from './database.ts';

type Row = Record<string, SQLOutputValue>;

const toStored = (row: Row): StoredProfile => ({ profile: JSON.parse(String(row.data)), visibility: row.visibility as StoredProfile['visibility'], updatedAt: String(row.updated_at) });
const toReview = (row: Row): Review => ({ rubricVersion: String(row.rubric_version), proposals: JSON.parse(String(row.proposals)), createdAt: String(row.created_at) });

export const reviewsOf = (db: DatabaseSync, subject: string): Review[] =>
  db.prepare('select rubric_version, proposals, created_at from profile_reviews where owner_user_id = ? order by id').all(subject).map(toReview);

const KEPT_REVIEWS = 20;
const OWN_SELF_PROFILE = "owner_user_id = ? and kind = 'self'";

export function createProfileRepository(db: DatabaseSync): ProfileRepository {
  const asUser = createAccountTransactions(db);

  const namingConsentRefusal = <T>(work: Promise<T>) =>
    work.catch((error: Error) => {
      throw error.message.includes('consent is required') ? new ConsentRequired() : error;
    });

  return {
    get: (subject) =>
      asUser(subject, () => {
        const row = db.prepare(`select data, visibility, updated_at from profiles where ${OWN_SELF_PROFILE}`).get(subject);
        return row ? toStored(row) : null;
      }),

    save: (subject, profile) =>
      namingConsentRefusal(
        asUser(subject, () => {
          rejectTextPostgresCannotStore(profile);
          return toStored(
            db
              .prepare(
                `insert into profiles (id, owner_user_id, kind, data) values (?, ?, 'self', ?)
                 on conflict (owner_user_id) where kind = 'self'
                 do update set data = excluded.data, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 returning data, visibility, updated_at`,
              )
              .get(randomUUID(), subject, JSON.stringify(profile))!,
          );
        }),
      ),

    delete: (subject) => asUser(subject, () => Number(db.prepare(`delete from profiles where ${OWN_SELF_PROFILE}`).run(subject).changes) > 0),

    saveReview: (subject, rubricVersion, proposals) =>
      namingConsentRefusal(
        asUser(subject, () => {
          rejectTextPostgresCannotStore([rubricVersion, proposals]);
          const row = db
            .prepare(
              `insert into profile_reviews (owner_user_id, profile_id, rubric_version, proposals)
               select owner_user_id, id, ?, ? from profiles where ${OWN_SELF_PROFILE}
               returning rubric_version, proposals, created_at`,
            )
            .get(rubricVersion, JSON.stringify(proposals), subject);
          if (!row) throw new NoProfile();
          db.prepare(
            `delete from profile_reviews where owner_user_id = ? and id not in
               (select id from profile_reviews where owner_user_id = ? order by id desc limit ?)`,
          ).run(subject, subject, KEPT_REVIEWS);
          return toReview(row);
        }),
      ),

    latestReview: (subject) => asUser(subject, () => reviewsOf(db, subject).at(-1) ?? null),
  };
}
