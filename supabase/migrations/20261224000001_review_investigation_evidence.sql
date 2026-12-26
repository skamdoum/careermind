-- One user decision, one transaction. Keep the caller's RLS policies in force.
begin;
create function public.review_investigation_evidence(p_investigation uuid, p_review jsonb)
returns setof public.gap_investigation_evidence
language plpgsql security invoker set search_path = '' as $$
declare
  actor uuid := auth.uid();
  total integer;
  selected integer;
  changed integer;
begin
  if actor is null or jsonb_typeof(p_review) is distinct from 'array' then
    raise exception 'Invalid review' using errcode = '22023';
  end if;
  perform 1 from public.profiles p
    join public.career_profiles c on c.id = p.active_career_profile_id and c.user_id = p.id
    join public.gap_investigations i on i.career_profile_id = c.id and i.user_id = p.id
    where p.id = actor and i.id = p_investigation and i.status = 'concluded'
    for share of p, c, i;
  if not found then raise exception 'Unavailable investigation' using errcode = '42501'; end if;

  -- Check even unselected rows. A changed review invalidates the whole snapshot.
  perform 1 from public.gap_investigation_evidence
    where investigation_id = p_investigation and user_id = actor order by id for update;
  get diagnostics total = row_count;
  select count(*) filter (where r.approve), count(distinct e.id) into selected, changed
    from jsonb_to_recordset(p_review) r(id uuid, updated_at timestamptz, user_status text, approve boolean, wording text)
    join public.gap_investigation_evidence e on e.id = r.id
    where e.investigation_id = p_investigation and e.user_id = actor
      and e.updated_at = r.updated_at and e.user_status = r.user_status
      and (r.approve = false or (r.approve and e.user_status = 'pending'
        and r.wording = coalesce(e.user_edit, e.claim) and length(trim(r.wording)) > 0));
  if selected = 0 or total <> jsonb_array_length(p_review) or changed <> total then
    raise exception 'Evidence changed' using errcode = 'P0001';
  end if;

  return query
    update public.gap_investigation_evidence e
    set user_status = case when e.user_edit is null then 'confirmed' else 'edited' end,
        updated_at = clock_timestamp()
    from jsonb_to_recordset(p_review) r(id uuid, approve boolean)
    where r.approve and e.id = r.id and e.user_id = actor
      and e.investigation_id = p_investigation and e.user_status = 'pending'
    returning e.*;
  get diagnostics changed = row_count;
  if changed <> selected then raise exception 'Review incomplete' using errcode = 'P0001'; end if;
end $$;
revoke all on function public.review_investigation_evidence(uuid,jsonb) from public, anon;
grant execute on function public.review_investigation_evidence(uuid,jsonb) to authenticated;
commit;
