begin;
-- Seat 0 is for the supervised internal test only. Retire it after validation.
create table beta_access.google_members (
  seat smallint primary key check (seat between 0 and 5),
  email text unique not null check (email = lower(btrim(email)) and email like '_%@_%'),
  expires_at timestamptz not null
);
alter table beta_access.google_members enable row level security;
revoke all on beta_access.google_members from public, anon, authenticated, service_role;
grant select on beta_access.google_members to supabase_auth_admin;
create policy google_lookup on beta_access.google_members
  for select to supabase_auth_admin using (true);

create or replace function beta_access.wave_one_before_user_created(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  if event #>> '{user,app_metadata,provider}' = 'google'
     and coalesce(event #>> '{user,is_anonymous}', 'false') = 'false'
     and exists (select 1 from beta_access.google_members
       where email = lower(btrim(event #>> '{user,email}')) and expires_at > now())
  then return '{}'::jsonb;
  end if;
  return '{"error":{"http_code":403,"message":"Registration is by invitation only."}}'::jsonb;
end;
$$;

-- Also gate linked identities and refreshes. Trust Auth-owned identity data,
-- never user-editable profile metadata. Only operator-approved legacy IDs
-- may retain password sign-in. Populate and verify before enabling this hook.
create table beta_access.password_members (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table beta_access.password_members enable row level security;
revoke all on beta_access.password_members from public, anon, authenticated, service_role;
grant select on beta_access.password_members to supabase_auth_admin;
create policy password_lookup on beta_access.password_members
  for select to supabase_auth_admin using (true);

create function beta_access.wave_one_access_token(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare
  uid uuid := (event->>'user_id')::uuid;
  method text := event->>'authentication_method';
  address text := lower(event #>> '{claims,email}');
begin
  if uid::text = event #>> '{claims,sub}' and (
    ((method = 'password' or (method = 'token_refresh' and event #> '{claims,amr}' @> '[{"method":"password"}]'::jsonb))
     and exists (select 1 from auth.users u join beta_access.password_members p on p.user_id = u.id where u.id = uid
       and u.raw_app_meta_data->>'provider' = 'email' and lower(u.email) = address))
    or
    ((method = 'oauth' or (method = 'token_refresh' and event #> '{claims,amr}' @> '[{"method":"oauth"}]'::jsonb))
     and exists (select 1 from auth.identities i
       join beta_access.google_members m on m.email = lower(i.identity_data->>'email')
       where i.user_id = uid and i.provider = 'google'
       and i.identity_data->>'email_verified' = 'true'
       and m.email = address and m.expires_at > now()))
  ) then return jsonb_build_object('claims',event->'claims');
  end if;
  return '{"error":{"http_code":403,"message":"Access is restricted to approved accounts."}}'::jsonb;
end;
$$;
revoke all on function beta_access.wave_one_access_token(jsonb) from public, anon, authenticated, service_role;
grant execute on function beta_access.wave_one_access_token(jsonb) to supabase_auth_admin;
commit;
