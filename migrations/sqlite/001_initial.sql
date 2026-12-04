-- SQLite has no row-level security: the adapter filters by owner and the server only serves loopback.
-- Everything else the PostgreSQL schema enforces is enforced here too.
create table users (
  id text primary key,
  roles text not null default '[]' check (json_valid(roles)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;

create table consents (
  id integer primary key autoincrement,
  user_id text not null references users on delete cascade,
  purpose text not null check (purpose in ('profile_storage')),
  policy_version text not null,
  granted integer not null check (granted in (0, 1)),
  recorded_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;
create index consents_by_user on consents (user_id);

create table profiles (
  id text primary key,
  owner_user_id text not null references users on delete cascade,
  kind text not null check (kind in ('self', 'recruiter_managed')),
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  data text not null default '{}' check (json_valid(data)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  check (kind = 'self' or visibility = 'private')
) strict;
create index profiles_by_owner on profiles (owner_user_id);
create unique index one_self_profile on profiles (owner_user_id) where kind = 'self';

create table profile_reviews (
  id integer primary key autoincrement,
  owner_user_id text not null references users on delete cascade,
  profile_id text not null references profiles on delete cascade,
  rubric_version text not null,
  proposals text not null check (json_valid(proposals)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;
create index reviews_by_owner on profile_reviews (owner_user_id);
create index reviews_by_profile on profile_reviews (profile_id);

create view latest_consents as
  select user_id, purpose, granted from consents where id in (select max(id) from consents group by user_id, purpose);

create trigger known_roles_on_insert before insert on users
when exists (select 1 from json_each(new.roles) where value not in ('candidate', 'recruiter'))
begin select raise(abort, 'unknown role'); end;
create trigger known_roles_on_update before update on users
when exists (select 1 from json_each(new.roles) where value not in ('candidate', 'recruiter'))
begin select raise(abort, 'unknown role'); end;

create trigger consents_are_final before update on consents
begin select raise(abort, 'a consent cannot be edited'); end;

create trigger guard_new_profile before insert on profiles
when not exists (select 1 from latest_consents where user_id = new.owner_user_id and purpose = 'profile_storage' and granted = 1)
begin select raise(abort, 'profile_storage consent is required'); end;

create trigger fixed_profile_identity before update on profiles
when new.kind <> old.kind or new.owner_user_id <> old.owner_user_id
begin select raise(abort, 'a profile cannot change its kind or owner'); end;

-- Making a profile private stays possible without consent.
create trigger guard_changed_profile before update on profiles
when not (new.data = old.data and (new.visibility = old.visibility or new.visibility = 'private'))
  and not exists (select 1 from latest_consents where user_id = new.owner_user_id and purpose = 'profile_storage' and granted = 1)
begin select raise(abort, 'profile_storage consent is required'); end;

create trigger unpublish_on_revocation after insert on consents
when new.granted = 0 and new.purpose = 'profile_storage'
begin update profiles set visibility = 'private' where owner_user_id = new.user_id and visibility <> 'private'; end;

-- "insert or replace" and "update or replace" remove the old row without firing delete triggers, so
-- a taken id is refused here, and identifiers never change.
create trigger known_user_stays before insert on users
when exists (select 1 from users where id = new.id)
begin select raise(ignore); end;
create trigger fixed_user_id before update on users
when new.id <> old.id
begin select raise(abort, 'an account cannot change its id'); end;
create trigger consent_ids_are_final before insert on consents
when exists (select 1 from consents where id = new.id)
begin select raise(abort, 'a consent cannot be edited'); end;
-- Consents leave only together with their account (the cascade runs after the user row is gone).
create trigger consents_stay before delete on consents
when exists (select 1 from users where id = old.user_id)
begin select raise(abort, 'a consent cannot be removed'); end;
create trigger profile_ids_are_taken before insert on profiles
when exists (select 1 from profiles where id = new.id)
begin select raise(abort, 'a profile cannot change its kind or owner'); end;
create trigger fixed_profile_id before update on profiles
when new.id <> old.id
begin select raise(abort, 'a profile cannot change its id'); end;
create trigger review_ids_are_taken before insert on profile_reviews
when exists (select 1 from profile_reviews where id = new.id)
begin select raise(abort, 'a review cannot be edited'); end;

-- Reviews quote profile text, so they need the same consent.
create trigger guard_new_review before insert on profile_reviews
when not exists (select 1 from latest_consents where user_id = new.owner_user_id and purpose = 'profile_storage' and granted = 1)
begin select raise(abort, 'profile_storage consent is required'); end;
create trigger review_of_own_profile before insert on profile_reviews
when not exists (select 1 from profiles where id = new.profile_id and owner_user_id = new.owner_user_id)
begin select raise(abort, 'a review must belong to the owner of its profile'); end;
create trigger reviews_are_final before update on profile_reviews
begin select raise(abort, 'a review cannot be edited'); end;
