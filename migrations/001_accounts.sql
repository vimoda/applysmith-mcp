-- Runs as the owner. The application connects as applysmith_app, which row-level security binds.
do $$ begin
  if not exists (select from pg_roles where rolname = 'applysmith_app') then
    create role applysmith_app login nosuperuser nobypassrls;
  end if;
end $$;

create function current_user_id() returns text language sql stable set search_path = public, pg_temp
  as $$ select nullif(current_setting('app.user_id', true), '') $$;

create table users (
  id text primary key,
  roles text[] not null default '{}' check (roles <@ array['candidate', 'recruiter']),
  created_at timestamptz not null default now()
);

create table consents (
  id bigint generated always as identity primary key,
  user_id text not null references users on delete cascade,
  purpose text not null check (purpose in ('profile_storage')),
  policy_version text not null,
  granted boolean not null,
  recorded_at timestamptz not null default now()
);

create table profiles (
  id uuid primary key default gen_random_uuid(),
  owner_user_id text not null references users on delete cascade,
  kind text not null check (kind in ('self', 'recruiter_managed')),
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check (kind = 'self' or visibility = 'private')
);
create index on profiles (owner_user_id);
create index on consents (user_id);

-- Serializes everything that depends on one user's consent until the transaction ends.
create function lock_consent(owner text) returns void language sql volatile set search_path = public, pg_temp
  as $$ select pg_advisory_xact_lock(hashtextextended('applysmith:consent:' || coalesce(owner, ''), 0)) $$;

-- Taken before any profile row is locked, so a writer and a revocation cannot deadlock.
create function lock_own_consent() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  perform lock_consent(current_user_id());
  return null;
end $$;
create trigger lock_own_consent before insert or update on profiles for each statement execute function lock_own_consent();

create function lock_new_consent() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  perform lock_consent(new.user_id);
  return new;
end $$;
create trigger lock_new_consent before insert on consents for each row execute function lock_new_consent();

create function has_consent(owner text, wanted text) returns boolean language sql stable set search_path = public, pg_temp
  as $$ select coalesce((select granted from consents where user_id = owner and purpose = wanted order by id desc limit 1), false) $$;

create function guard_profile() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  perform lock_consent(new.owner_user_id);
  if tg_op = 'UPDATE' then
    if new.kind <> old.kind or new.owner_user_id <> old.owner_user_id then
      raise exception 'a profile cannot change its kind or owner';
    end if;
    -- Making a profile private stays possible without consent.
    if new.data = old.data and (new.visibility = old.visibility or new.visibility = 'private') then
      return new;
    end if;
  end if;
  if not has_consent(new.owner_user_id, 'profile_storage') then
    raise exception 'profile_storage consent is required';
  end if;
  return new;
end $$;
create trigger guard_profile before insert or update on profiles for each row execute function guard_profile();

create function unpublish_on_revocation() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if not new.granted and new.purpose = 'profile_storage' then
    update profiles set visibility = 'private' where owner_user_id = new.user_id and visibility <> 'private';
  end if;
  return new;
end $$;
create trigger unpublish_on_revocation after insert on consents for each row execute function unpublish_on_revocation();

alter table users enable row level security;
alter table consents enable row level security;
alter table profiles enable row level security;

create policy own_user on users using (id = current_user_id()) with check (id = current_user_id());
create policy read_own_consents on consents for select using (user_id = current_user_id());
create policy add_own_consents on consents for insert with check (user_id = current_user_id());
create policy read_profiles on profiles for select
  using (owner_user_id = current_user_id() or (current_user_id() is not null and kind = 'self' and visibility = 'public'));
create policy add_own_profiles on profiles for insert with check (owner_user_id = current_user_id());
create policy change_own_profiles on profiles for update using (owner_user_id = current_user_id()) with check (owner_user_id = current_user_id());
create policy remove_own_profiles on profiles for delete using (owner_user_id = current_user_id());

grant select, insert, update, delete on users, profiles to applysmith_app;
grant select on consents to applysmith_app;
-- id and recorded_at are always assigned by the database.
grant insert (user_id, purpose, policy_version, granted) on consents to applysmith_app;
