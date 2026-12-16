create table if not exists public.note_comments (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.follow_up_notes(id) on delete cascade,
  content text not null check (length(trim(content)) > 0),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists note_comments_note_id_idx
  on public.note_comments (note_id, created_at desc);

create table if not exists public.note_attachments (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.follow_up_notes(id) on delete cascade,
  file_name text not null,
  storage_path text not null,
  file_size bigint not null default 0,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists note_attachments_note_id_idx
  on public.note_attachments (note_id, created_at desc);

create table if not exists public.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'manager', 'member')),
  updated_at timestamptz not null default now()
);

insert into storage.buckets (id, name, public)
values ('report-evidence', 'report-evidence', false)
on conflict (id) do nothing;

alter table public.note_comments enable row level security;
alter table public.note_attachments enable row level security;
alter table public.user_roles enable row level security;

drop policy if exists "Authenticated users can read note comments"
  on public.note_comments;
create policy "Authenticated users can read note comments"
  on public.note_comments for select to authenticated
  using (true);

drop policy if exists "Authenticated users can create note comments"
  on public.note_comments;
create policy "Authenticated users can create note comments"
  on public.note_comments for insert to authenticated
  with check (created_by = (select auth.uid()));

drop policy if exists "Authors can delete note comments"
  on public.note_comments;
create policy "Authors can delete note comments"
  on public.note_comments for delete to authenticated
  using (created_by = (select auth.uid()));

drop policy if exists "Authenticated users can read note attachments"
  on public.note_attachments;
create policy "Authenticated users can read note attachments"
  on public.note_attachments for select to authenticated
  using (true);

drop policy if exists "Authenticated users can create note attachments"
  on public.note_attachments;
create policy "Authenticated users can create note attachments"
  on public.note_attachments for insert to authenticated
  with check (created_by = (select auth.uid()));

drop policy if exists "Authors can delete note attachments"
  on public.note_attachments;
create policy "Authors can delete note attachments"
  on public.note_attachments for delete to authenticated
  using (created_by = (select auth.uid()));

drop policy if exists "Users can read their own role"
  on public.user_roles;
create policy "Users can read their own role"
  on public.user_roles for select to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.get_my_role()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select role from public.user_roles where user_id = auth.uid()),
    'member'
  );
$$;

revoke all on function public.get_my_role() from public, anon;
grant execute on function public.get_my_role() to authenticated;

drop policy if exists "Authenticated users can read evidence"
  on storage.objects;
create policy "Authenticated users can read evidence"
  on storage.objects for select to authenticated
  using (bucket_id = 'report-evidence');

drop policy if exists "Authenticated users can upload evidence"
  on storage.objects;
create policy "Authenticated users can upload evidence"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'report-evidence');

drop policy if exists "Evidence owner can delete"
  on storage.objects;
create policy "Evidence owner can delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'report-evidence' and owner_id::text = (select auth.uid())::text);

grant select, insert, delete on public.note_comments to authenticated;
grant select, insert, delete on public.note_attachments to authenticated;
