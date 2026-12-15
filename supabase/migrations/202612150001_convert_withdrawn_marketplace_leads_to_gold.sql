begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

create function public.can_convert_withdrawn_marketplace_lead_to_gold(p_owner_request_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.leads l
    join public.owner_requests r on r.id = l.owner_request_id
    where r.id = p_owner_request_id
      and r.status in ('to_verify', 'pending', 'approved')
      and l.visibility_mode = 'public'
      and l.published_at is not null
      and l.internal_status = 'cancelled'
      and l.public_status = 'unavailable'
      and l.shared_slots_sold = 0 and l.exclusive_purchase_id is null
      and exists (
        select 1 from public.audit_logs a where a.entity_type = 'owner_request'
          and a.entity_id = r.id and a.action = 'lead.withdrawn_to_review'
          and a.before #>> '{publication,id}' = l.id::text
      )
      and not exists (select 1 from public.lead_purchases p where p.lead_id = l.id)
      and not exists (select 1 from public.purchase_attempts p where p.lead_id = l.id)
      and not exists (select 1 from public.marketplace_booking_calls b where b.lead_id = l.id)
  );
$$;
revoke all on function public.can_convert_withdrawn_marketplace_lead_to_gold(uuid) from public, anon, authenticated;
grant execute on function public.can_convert_withdrawn_marketplace_lead_to_gold(uuid) to service_role;

create or replace function public.save_marketplace_gold_offer(
  p_owner_request_id uuid, p_member_id uuid, p_title text, p_public_description text,
  p_status text, p_actor_profile_id uuid
) returns public.marketplace_gold_offers language plpgsql security definer set search_path = ''
as $$
declare
  v_owner public.owner_requests;
  v_offer public.marketplace_gold_offers;
  v_property uuid;
  v_classic_id uuid;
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
      or v_owner.status not in ('to_verify','pending','approved') then
      raise exception 'gold_lead_not_eligible';
    end if;
    -- Purchases and republication serialize on this same classical publication row.
    select id into v_classic_id from public.leads where owner_request_id = p_owner_request_id for update;
    if v_classic_id is not null and not public.can_convert_withdrawn_marketplace_lead_to_gold(p_owner_request_id) then
      raise exception 'gold_classic_conversion_blocked';
    end if;
    select id into v_property from public.properties where owner_request_id=p_owner_request_id;
    if v_property is null then raise exception 'gold_property_missing'; end if;
    insert into public.marketplace_gold_offers(owner_request_id, property_id, member_id, title, public_description, published_by)
    values(p_owner_request_id, v_property, p_member_id, p_title, p_public_description, p_actor_profile_id)
    returning * into v_offer;
    if v_classic_id is not null then
      update public.marketplace_financial_estimates
      set is_visible = false, lead_id = null, owner_request_id = p_owner_request_id
      where lead_id = v_classic_id or owner_request_id = p_owner_request_id;
    end if;
    update public.owner_requests set status='published' where id=p_owner_request_id;
  end if;
  return v_offer;
end;
$$;

create function public.prevent_reactivating_converted_gold_lead()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (new.internal_status <> 'cancelled' or new.public_status <> 'unavailable')
    and exists (select 1 from public.marketplace_gold_offers where owner_request_id = new.owner_request_id) then
    raise exception 'gold_not_directly_purchasable';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_reactivating_converted_gold_lead() from public, anon, authenticated;
create trigger prevent_reactivating_converted_gold_lead
before update of internal_status, public_status on public.leads
for each row when (old.internal_status = 'cancelled')
execute function public.prevent_reactivating_converted_gold_lead();

notify pgrst, 'reload schema';
commit;
