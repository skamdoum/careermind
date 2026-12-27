begin;
-- No invitations are created by this migration. Seat 0 is the permanent founder.
create table beta_access.links (
  seat smallint primary key check (seat between 1 and 5),
  proof_hash text unique not null check (proof_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null default (now() + interval '7 days'),
  revoked_at timestamptz,
  claimed_at timestamptz,
  google_sub text unique,
  email text unique,
  internal_test boolean not null default false,
  check ((claimed_at is null) = (google_sub is null) and (email is null) = (google_sub is null))
);
alter table beta_access.links enable row level security;
revoke all on beta_access.links from public, anon, authenticated, service_role;
grant select on beta_access.links to supabase_auth_admin;
create policy hook_lookup on beta_access.links for select to supabase_auth_admin using (true);

-- Only the server can derive the one-use proof from the fragment and private
-- key. The public RPC never accepts a URL token or a stored digest as proof.
create function public.claim_wave_one_link(proof text, address text, subject text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  target smallint;
begin
  if proof is null or proof !~ '^[a-f0-9]{64}$' or subject is null
    or subject !~ '^[0-9]{1,64}$' or address is null or length(address)>254
    or address <> lower(btrim(address)) or address !~ '^[^@[:space:]]+@[^@[:space:]]+$'
  then return false; end if;
  select seat into target from beta_access.links
    where proof_hash = encode(sha256(convert_to(proof,'UTF8')),'hex')
      and claimed_at is null and revoked_at is null and expires_at > clock_timestamp()
    for update;
  if target is null or exists(select from auth.users u where lower(u.email)=address)
    or exists(select from auth.identities i where lower(i.identity_data->>'email')=address
      or (i.provider='google' and i.identity_data->>'sub'=subject))
  then return false; end if;
  insert into beta_access.google_members(seat,email,expires_at)
    values(target,address,clock_timestamp()+interval '14 days');
  update beta_access.links set claimed_at=clock_timestamp(), google_sub=subject, email=address
    where seat=target;
  return true;
exception when unique_violation then return false;
end;
$$;
revoke all on function public.claim_wave_one_link(text,text,text) from public, authenticated, service_role;
grant execute on function public.claim_wave_one_link(text,text,text) to anon;

-- Retirement must also close the pre-creation gate if enrollment stopped
-- between claiming the link and creating the account.
create function beta_access.retire_link() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from beta_access.google_members
    where seat=old.seat and seat between 1 and 5 and email=old.email;
  return new;
end;
$$;
revoke all on function beta_access.retire_link() from public, anon, authenticated, service_role;
create trigger retire_link after update of revoked_at on beta_access.links
  for each row when (new.revoked_at is not null) execute function beta_access.retire_link();

-- Keep password and founder eligibility unchanged. For new seats require
-- the exact Google subject even when the email address is later reassigned.
alter function beta_access.wave_one_access_token(jsonb) rename to wave_one_base_token;
create function beta_access.wave_one_access_token(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  result jsonb := beta_access.wave_one_base_token(event);
begin
  if result ? 'claims' and exists (
    select from beta_access.links l where l.email=lower(event #>> '{claims,email}')
      and (l.revoked_at is not null or not exists (
        select from auth.identities i where i.user_id=(event->>'user_id')::uuid
          and i.provider='google' and i.identity_data->>'sub'=l.google_sub
          and lower(i.identity_data->>'email')=l.email and i.identity_data->>'email_verified'='true'
      ))
  ) then return '{"error":{"http_code":403,"message":"Access is restricted to approved accounts."}}'::jsonb;
  end if;
  return result;
end;
$$;
revoke all on function beta_access.wave_one_access_token(jsonb) from public, anon, authenticated, service_role;
grant execute on function beta_access.wave_one_access_token(jsonb) to supabase_auth_admin;
commit;
