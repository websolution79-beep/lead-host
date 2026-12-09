begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lead-property-photos', 'lead-property-photos', false, 2097152, array['image/webp']);

create table public.owner_request_photos (
  id uuid primary key,
  owner_request_id uuid not null references public.owner_requests(id) on delete restrict,
  slot smallint not null check (slot between 1 and 20),
  uploaded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (owner_request_id, slot)
);

alter table public.owner_request_photos enable row level security;
revoke all on public.owner_request_photos from public, anon, authenticated;
grant select on public.owner_request_photos to service_role;

-- A restrictive policy also protects against broad policies for other buckets.
create policy lead_property_photos_server_only on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'lead-property-photos')
  with check (bucket_id <> 'lead-property-photos');

create function public.attach_owner_request_photo(p_owner_request_id uuid, p_photo_id uuid, p_actor uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  available_slot smallint;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lead-photo:' || p_owner_request_id::text, 0));
  select slots.n into available_slot
  from pg_catalog.generate_series(1, 20) as slots(n)
  where not exists (
    select 1 from public.owner_request_photos
    where owner_request_id = p_owner_request_id and slot = slots.n
  )
  order by slots.n limit 1;
  if available_slot is null then raise exception 'lead_photo_limit'; end if;

  insert into public.owner_request_photos(id, owner_request_id, slot, uploaded_by)
  values(p_photo_id, p_owner_request_id, available_slot, p_actor);
  return p_photo_id;
end;
$$;

revoke all on function public.attach_owner_request_photo(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.attach_owner_request_photo(uuid,uuid,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
