begin;
-- Keep the existing aggregate API. Classify completed sign-ins only, and
-- retain historical attribution after access expires. Internal always wins.
alter function public.beta_scorecard_report(date,uuid[],uuid[]) set schema beta_access;
revoke execute on function beta_access.beta_scorecard_report(date,uuid[],uuid[]) from service_role;
create function public.beta_scorecard_report(p_week_start date,p_external_ids uuid[],p_internal_ids uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  with linked as (
    select distinct i.user_id,l.internal_test from beta_access.links l
      join auth.identities i on i.provider='google' and i.identity_data->>'sub'=l.google_sub
        and lower(i.identity_data->>'email')=l.email and i.identity_data->>'email_verified'='true'
      join auth.users u on u.id=i.user_id and u.last_sign_in_at is not null
  )
  select beta_access.beta_scorecard_report(p_week_start,
    array(select unnest(p_external_ids) union select user_id from linked where not internal_test),
    array(select unnest(p_internal_ids) union select user_id from linked where internal_test));
$$;
revoke all on function public.beta_scorecard_report(date,uuid[],uuid[]) from public,anon,authenticated;
grant execute on function public.beta_scorecard_report(date,uuid[],uuid[]) to service_role;
commit;
