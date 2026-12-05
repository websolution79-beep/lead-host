begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

-- Match the Premium counter: the API authenticates the visitor, and each
-- detail opening for a published offer increments the existing total.
create function public.record_marketplace_gold_view_v2(p_offer_id uuid)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_count bigint;
begin
  insert into public.marketplace_gold_views as views(offer_id, view_count)
  select id, 1 from public.marketplace_gold_offers
  where id = p_offer_id and published_at is not null
  on conflict (offer_id) do update set view_count = views.view_count + 1
  returning view_count into v_count;

  if v_count is null then raise exception 'marketplace_lead_not_found'; end if;
  return v_count;
end;
$$;

revoke all on function public.record_marketplace_gold_view_v2(uuid) from public, anon, authenticated;
grant execute on function public.record_marketplace_gold_view_v2(uuid) to service_role;
notify pgrst, 'reload schema';
commit;
