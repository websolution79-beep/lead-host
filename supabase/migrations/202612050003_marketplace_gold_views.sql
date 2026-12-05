begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

create table public.marketplace_gold_views (
  offer_id uuid primary key references public.marketplace_gold_offers(id) on delete cascade,
  view_count bigint not null check (view_count > 0)
);

alter table public.marketplace_gold_views enable row level security;
revoke all on public.marketplace_gold_views from public, anon, authenticated;

create function public.record_marketplace_gold_view(p_offer_id uuid, p_profile_id uuid)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_count bigint;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = p_profile_id and p.status = 'active'
      and exists (select 1 from public.user_roles r where r.profile_id = p.id and r.role = 'property_manager')
      and not exists (select 1 from public.user_roles r where r.profile_id = p.id and r.role in ('super_admin','team_member'))
  ) then raise exception 'gold_view_not_allowed'; end if;

  perform 1 from public.marketplace_gold_offers
    where id = p_offer_id and status = 'available' for share;
  if not found then raise exception 'marketplace_lead_not_found'; end if;

  insert into public.marketplace_gold_views as views(offer_id, view_count)
  values(p_offer_id, 1)
  on conflict (offer_id) do update set view_count = views.view_count + 1
  returning view_count into v_count;

  return v_count;
end;
$$;

create function public.get_marketplace_gold_view_counts(p_offer_ids uuid[])
returns table (offer_id uuid, view_count bigint)
language sql stable security definer set search_path = ''
as $$
  select v.offer_id, v.view_count from public.marketplace_gold_views v
  where v.offer_id = any(p_offer_ids);
$$;

revoke all on function public.record_marketplace_gold_view(uuid,uuid) from public, anon, authenticated;
revoke all on function public.get_marketplace_gold_view_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.record_marketplace_gold_view(uuid,uuid) to service_role;
grant execute on function public.get_marketplace_gold_view_counts(uuid[]) to service_role;
notify pgrst, 'reload schema';
commit;
