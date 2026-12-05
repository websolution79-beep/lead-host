begin;
set local lock_timeout = '3s';

create table public.marketplace_gold_contacts (
  member_id uuid primary key references public.team_members(id) on delete cascade,
  whatsapp_number text not null check (whatsapp_number ~ '^[1-9][0-9]{7,14}$'),
  updated_at timestamptz not null default now()
);

create table public.marketplace_gold_offers (
  id uuid primary key default gen_random_uuid(),
  owner_request_id uuid not null unique references public.owner_requests(id) on delete restrict,
  property_id uuid not null references public.properties(id) on delete restrict,
  member_id uuid not null references public.team_members(id) on delete restrict,
  title text not null check (char_length(btrim(title)) between 2 and 180),
  public_description text not null check (char_length(btrim(public_description)) between 3 and 2000),
  status text not null default 'available' check (status in ('available', 'assigned', 'withdrawn')),
  published_at timestamptz not null default now(),
  published_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index marketplace_gold_offers_status_idx on public.marketplace_gold_offers(status,published_at desc);
alter table public.marketplace_gold_contacts enable row level security;
alter table public.marketplace_gold_offers enable row level security;
revoke all on public.marketplace_gold_contacts, public.marketplace_gold_offers from public, anon, authenticated;
grant select,insert,update,delete on public.marketplace_gold_contacts to service_role;
grant select,update on public.marketplace_gold_offers to service_role;

create function public.save_marketplace_gold_offer(
  p_owner_request_id uuid, p_member_id uuid, p_title text, p_public_description text,
  p_status text, p_actor_profile_id uuid
) returns public.marketplace_gold_offers language plpgsql security definer set search_path = ''
as $$
declare
  v_owner public.owner_requests;
  v_offer public.marketplace_gold_offers;
  v_property uuid;
begin
  select * into v_owner from public.owner_requests where id = p_owner_request_id for update;
  if not found then raise exception 'gold_lead_not_found'; end if;
  select * into v_offer from public.marketplace_gold_offers where owner_request_id = p_owner_request_id for update;
  if p_status = 'available' and not exists (
    select 1 from public.marketplace_gold_contacts c
    join public.team_members m on m.id=c.member_id and m.status='active'
    join public.profiles p on p.id=m.profile_id and p.status='active'
    where c.member_id=p_member_id
  ) then raise exception 'gold_referent_unavailable'; end if;
  if v_offer.id is not null then
    update public.marketplace_gold_offers set member_id=case when p_status='available' then p_member_id else member_id end,
      title=p_title, public_description=p_public_description, status=p_status, updated_at=now()
    where id=v_offer.id returning * into v_offer;
  else
    if p_status is distinct from 'available'
      or v_owner.status not in ('to_verify','pending','approved')
      or exists(select 1 from public.leads where owner_request_id=p_owner_request_id) then
      raise exception 'gold_lead_not_eligible';
    end if;
    select id into v_property from public.properties where owner_request_id=p_owner_request_id;
    if v_property is null then raise exception 'gold_property_missing'; end if;
    insert into public.marketplace_gold_offers(owner_request_id, property_id, member_id, title, public_description, published_by)
    values(p_owner_request_id, v_property, p_member_id, p_title, p_public_description, p_actor_profile_id)
    returning * into v_offer;
    update public.owner_requests set status='published' where id=p_owner_request_id;
  end if;
  return v_offer;
end;
$$;
revoke all on function public.save_marketplace_gold_offer(uuid,uuid,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.save_marketplace_gold_offer(uuid,uuid,text,text,text,uuid) to service_role;

create function public.prevent_regular_publication_for_gold()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.owner_requests where id=new.owner_request_id for update;
  if exists(select 1 from public.marketplace_gold_offers where owner_request_id=new.owner_request_id) then
    raise exception 'gold_not_directly_purchasable';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_regular_publication_for_gold() from public,anon,authenticated;
create trigger prevent_regular_publication_for_gold before insert or update of owner_request_id on public.leads
for each row execute function public.prevent_regular_publication_for_gold();
commit;
