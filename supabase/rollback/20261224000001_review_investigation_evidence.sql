-- Forward corrective migration if FV-004D must be withdrawn.
-- Stop batch reviews first. Preserve evidence decisions and migration history.
begin;
set local lock_timeout = '5s';
drop function public.review_investigation_evidence(uuid, jsonb) restrict;
commit;
