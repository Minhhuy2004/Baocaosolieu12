create table if not exists public.report_targets (
  id uuid primary key default gen_random_uuid(),
  period text not null check (length(trim(period)) > 0),
  scope_type text not null check (scope_type in ('unit', 'member')),
  scope_name text not null check (length(trim(scope_name)) > 0),
  member_code text not null default '',
  hdv_target numeric(20, 4) not null default 0 check (hdv_target >= 0),
  td_target numeric(20, 4) not null default 0 check (td_target >= 0),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (period, scope_type, scope_name, member_code)
);

create index if not exists report_targets_period_idx
  on public.report_targets (period desc, scope_name);

alter table public.report_targets enable row level security;

drop policy if exists "Authenticated users can read report targets"
  on public.report_targets;
create policy "Authenticated users can read report targets"
  on public.report_targets for select to authenticated
  using (true);

drop policy if exists "Authenticated users can manage report targets"
  on public.report_targets;
create policy "Authenticated users can manage report targets"
  on public.report_targets for all to authenticated
  using (true)
  with check (true);

create or replace function public.set_report_target_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists report_targets_set_updated_at
  on public.report_targets;
create trigger report_targets_set_updated_at
  before update on public.report_targets
  for each row execute function public.set_report_target_updated_at();

grant select, insert, update, delete on public.report_targets to authenticated;
