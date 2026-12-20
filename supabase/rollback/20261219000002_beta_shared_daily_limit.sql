-- Shared beta allowance only. Preserve existing counters, reservations and function grants.
do $quota$
declare
  definition text := pg_get_functiondef('public.ai_usage_claim(uuid,text,text,text,integer)'::regprocedure);
  expected constant text := $line$lim := case cat when 'analysis' then 5 when 'gap' then 20 else 15 end;$line$;
  replacement constant text := $line$lim := case cat when 'analysis' then 5 when 'gap' then 20 else 10 end;$line$;
begin
  perform pg_advisory_xact_lock(8913,1);
  if array_length(string_to_array(definition, expected), 1) is distinct from 2 then
    raise exception 'Unexpected ai_usage_claim quota definition. Review before changing it.';
  end if;
  execute replace(definition, expected, replacement);
end $quota$;
