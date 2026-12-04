alter table profiles add column updated_at timestamptz not null default now();
create unique index one_self_profile on profiles (owner_user_id) where kind = 'self';

create table profile_reviews (
  id bigint generated always as identity primary key,
  owner_user_id text not null references users on delete cascade,
  profile_id uuid not null references profiles on delete cascade,
  rubric_version text not null,
  proposals jsonb not null,
  created_at timestamptz not null default now()
);
create index on profile_reviews (owner_user_id);
create index on profile_reviews (profile_id);

-- Reviews quote profile text, so they need the same consent.
create function guard_review() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  perform lock_consent(new.owner_user_id);
  if not has_consent(new.owner_user_id, 'profile_storage') then
    raise exception 'profile_storage consent is required';
  end if;
  return new;
end $$;
create trigger guard_review before insert on profile_reviews for each row execute function guard_review();

alter table profile_reviews enable row level security;
create policy read_own_reviews on profile_reviews for select using (owner_user_id = current_user_id());
create policy add_own_reviews on profile_reviews for insert with check (
  owner_user_id = current_user_id()
  and exists (select 1 from profiles where profiles.id = profile_id and profiles.owner_user_id = current_user_id())
);
create policy remove_own_reviews on profile_reviews for delete using (owner_user_id = current_user_id());

grant select, delete on profile_reviews to applysmith_app;
grant insert (owner_user_id, profile_id, rubric_version, proposals) on profile_reviews to applysmith_app;
