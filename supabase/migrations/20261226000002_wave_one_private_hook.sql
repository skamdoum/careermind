-- The hosted Auth role has no USAGE on public. Keep the hook alongside
-- its private allowlist instead of granting access to application objects.
begin;
alter function public.wave_one_before_user_created(jsonb) set schema beta_access;
commit;
