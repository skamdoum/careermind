-- Activate separately in Auth > Hooks after seeding approved addresses privately.
begin;
create schema if not exists beta_access;
revoke all on schema beta_access from public, anon, authenticated, service_role;
create table beta_access.invited_emails (
  email text primary key check (email = lower(btrim(email)) and email <> ''),
  expires_at timestamptz not null
);
alter table beta_access.invited_emails enable row level security;
revoke all on beta_access.invited_emails from public, anon, authenticated, service_role;
grant usage on schema beta_access to supabase_auth_admin;
grant select on beta_access.invited_emails to supabase_auth_admin;
create policy registration_lookup on beta_access.invited_emails
  for select to supabase_auth_admin using (true);

create function public.wave_one_before_user_created(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  if event #>> '{user,app_metadata,provider}' = 'email'
     and coalesce(event #>> '{user,is_anonymous}', 'false') = 'false'
     and exists (select 1 from beta_access.invited_emails
       where email = lower(btrim(event #>> '{user,email}')) and expires_at > now())
  then return '{}'::jsonb;
  end if;
  return '{"error":{"http_code":403,"message":"Registration is by invitation only."}}'::jsonb;
end;
$$;
revoke all on function public.wave_one_before_user_created(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.wave_one_before_user_created(jsonb) to supabase_auth_admin;
commit;
