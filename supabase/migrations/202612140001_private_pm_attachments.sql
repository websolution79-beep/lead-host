begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pm-private-attachments', 'pm-private-attachments', false, 4194304,
  array['application/pdf', 'image/jpeg', 'image/png']);

create table public.pm_attachments (
  id uuid primary key,
  profile_id uuid not null references public.profiles(id) on delete restrict,
  slot smallint not null check (slot between 1 and 10),
  kind text not null check (kind in ('nda', 'other')),
  title text not null check (char_length(btrim(title)) between 1 and 100),
  file_name text not null check (char_length(file_name) between 1 and 180),
  mime_type text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  byte_size integer not null check (byte_size between 1 and 4194304),
  uploaded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (profile_id, slot)
);

create index pm_attachments_nda_idx on public.pm_attachments(profile_id) where kind = 'nda';
alter table public.pm_attachments enable row level security;
revoke all on public.pm_attachments from public, anon, authenticated;
grant select, delete on public.pm_attachments to service_role;

create policy pm_private_attachments_server_only on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'pm-private-attachments')
  with check (bucket_id <> 'pm-private-attachments');

create function public.attach_pm_document(
  p_profile_id uuid, p_id uuid, p_actor uuid, p_kind text,
  p_title text, p_file_name text, p_mime_type text, p_byte_size integer
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  available_slot smallint;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pm-document:' || p_profile_id::text, 0));
  if not exists (
    select 1 from public.user_roles where profile_id = p_profile_id and role = 'property_manager'
  ) then raise exception 'pm_document_not_found'; end if;

  select slots.n into available_slot
  from pg_catalog.generate_series(1, 10) as slots(n)
  where not exists (
    select 1 from public.pm_attachments where profile_id = p_profile_id and slot = slots.n
  )
  order by slots.n limit 1;
  if available_slot is null then raise exception 'pm_document_limit'; end if;

  insert into public.pm_attachments
    (id, profile_id, slot, kind, title, file_name, mime_type, byte_size, uploaded_by)
  values
    (p_id, p_profile_id, available_slot, p_kind, p_title, p_file_name, p_mime_type, p_byte_size, p_actor);
  return p_id;
end;
$$;

revoke all on function public.attach_pm_document(uuid,uuid,uuid,text,text,text,text,integer)
  from public, anon, authenticated;
grant execute on function public.attach_pm_document(uuid,uuid,uuid,text,text,text,text,integer) to service_role;
notify pgrst, 'reload schema';
commit;
