begin;
set local lock_timeout = '3s';

create table public.marketplace_gold_notification_jobs (
  offer_id uuid primary key references public.marketplace_gold_offers(id) on delete cascade,
  created_at timestamptz not null default now(),
  retry_at timestamptz not null default now(),
  internal_sent_at timestamptz,
  completed_at timestamptz
);
alter table public.marketplace_gold_notification_jobs enable row level security;
revoke all on public.marketplace_gold_notification_jobs from public, anon, authenticated;
grant select, update on public.marketplace_gold_notification_jobs to service_role;
create index marketplace_gold_notification_jobs_pending
  on public.marketplace_gold_notification_jobs (retry_at) where completed_at is null;

create function public.save_marketplace_gold_offer_with_notifications(
  p_owner_request_id uuid, p_member_id uuid, p_title text, p_public_description text,
  p_status text, p_actor_profile_id uuid
) returns public.marketplace_gold_offers language plpgsql security definer set search_path = ''
as $$
declare
  v_existing boolean;
  v_offer public.marketplace_gold_offers;
begin
  perform 1 from public.owner_requests where id = p_owner_request_id for update;
  select exists (select 1 from public.marketplace_gold_offers where owner_request_id = p_owner_request_id)
    into v_existing;
  v_offer := public.save_marketplace_gold_offer(p_owner_request_id, p_member_id, p_title,
    p_public_description, p_status, p_actor_profile_id);
  if not v_existing and v_offer.status = 'available' then
    insert into public.marketplace_gold_notification_jobs (offer_id) values (v_offer.id);
  end if;
  return v_offer;
end;
$$;

create function public.claim_marketplace_gold_notification(p_offer_id uuid)
returns table (title text, city text, owner_request_id uuid, lease_until timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  v_job public.marketplace_gold_notification_jobs;
  v_offer public.marketplace_gold_offers;
  v_city text;
begin
  update public.marketplace_gold_notification_jobs as j
    set retry_at = now() + interval '15 minutes'
    where j.offer_id = p_offer_id and j.completed_at is null and j.retry_at <= now()
    returning j.* into v_job;
  if not found then return; end if;
  select * into v_offer from public.marketplace_gold_offers where id = p_offer_id for update;
  if v_offer.status is distinct from 'available' then
    update public.marketplace_gold_notification_jobs set completed_at = now() where offer_id = p_offer_id;
    return;
  end if;
  select p.city into v_city from public.properties p where p.id = v_offer.property_id;
  if v_job.internal_sent_at is null then
    insert into public.notifications (profile_id, property_manager_id, event_type, title, body, metadata, sent_at)
    select p.id, pm.id, 'lead.gold_available', 'Nuovo Lead GOLD disponibile',
      v_offer.title || coalesce(' - ' || v_city, '') || '. Trattativa privata.',
      jsonb_build_object('gold_offer_id', p_offer_id, 'href', '/app/marketplace/' || p_offer_id::text), now()
    from public.property_manager_profiles pm join public.profiles p on p.id = pm.profile_id
    where p.status = 'active' and pm.verification_status <> 'suspended';
    update public.marketplace_gold_notification_jobs set internal_sent_at = now() where offer_id = p_offer_id;
  end if;
  return query select v_offer.title, v_city, v_offer.owner_request_id, v_job.retry_at;
end;
$$;

revoke all on function public.save_marketplace_gold_offer_with_notifications(uuid, uuid, text, text, text, uuid)
  from public, anon, authenticated;
revoke all on function public.claim_marketplace_gold_notification(uuid) from public, anon, authenticated;
grant execute on function public.save_marketplace_gold_offer_with_notifications(uuid, uuid, text, text, text, uuid) to service_role;
grant execute on function public.claim_marketplace_gold_notification(uuid) to service_role;

notify pgrst, 'reload schema';
commit;
