-- Private derived results. No browser access or changes to existing policies.
create table public.role_recommendations (
  user_id uuid not null references public.profiles(id) on delete cascade,
  career_profile_id uuid not null references public.career_profiles(id) on delete cascade,
  career_goal_id uuid not null references public.career_goals(id) on delete cascade,
  resume_id uuid not null references public.resumes(id) on delete cascade,
  analysis_a uuid not null references public.analyses(id) on delete cascade,
  analysis_b uuid not null references public.analyses(id) on delete cascade,
  analysis_c uuid references public.analyses(id) on delete cascade,
  source_hash text not null check (length(source_hash) = 64),
  recommendation jsonb not null check (jsonb_typeof(recommendation) = 'object'),
  created_at timestamptz not null default now(),
  primary key (user_id, source_hash)
);
alter table public.role_recommendations enable row level security;
revoke all on public.role_recommendations from public, anon, authenticated, service_role;
grant select, insert on public.role_recommendations to service_role;
