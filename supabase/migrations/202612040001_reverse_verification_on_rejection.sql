begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

do $migration$
declare v_check text;
begin
  select pg_get_expr(conbin, conrelid) into v_check
  from pg_constraint
  where conrelid = 'public.team_compensation_events'::regclass
    and conname = 'team_compensation_events_type' and contype = 'c';
  if v_check is null then raise exception 'team_compensation_event_type_constraint_missing'; end if;
  if position(quote_literal('lead_verification_reversal') in v_check) = 0 then
    alter table public.team_compensation_events drop constraint team_compensation_events_type;
    execute format('alter table public.team_compensation_events add constraint team_compensation_events_type check ((%s) or event_type = %L) not valid',
      v_check, 'lead_verification_reversal');
    alter table public.team_compensation_events validate constraint team_compensation_events_type;
  end if;
end;
$migration$;

create or replace function public.reverse_team_verification_on_rejection()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- The status update and its ledger entry commit together.
  insert into public.team_compensation_events (
    member_id, event_type, status, source_type, source_id, source_event_key,
    owner_request_id, amount_cents, fixed_rate_cents, currency, description, metadata, occurred_at
  )
  select original.member_id, 'lead_verification_reversal', 'accrued', 'owner_request', new.id::text,
    'lead_verification_reversal:' || original.id::text, new.id, -original.amount_cents,
    original.fixed_rate_cents, original.currency, 'Storno compenso verifica: lead scartato',
    jsonb_build_object('reverses_compensation_event_id', original.id, 'verification_claim_id', claim.id),
    clock_timestamp()
  from public.team_lead_verification_claims claim
  join public.team_compensation_events original on original.id = claim.compensation_event_id
    and original.owner_request_id = claim.owner_request_id and original.member_id = claim.member_id
  where claim.owner_request_id = new.id and claim.status = 'confirmed'
    and original.event_type = 'lead_verification' and original.status = 'accrued' and original.amount_cents > 0
  on conflict (source_event_key) do nothing;
  return new;
end;
$function$;

revoke all on function public.reverse_team_verification_on_rejection() from public, anon, authenticated;
drop trigger if exists reverse_team_verification_on_rejection on public.owner_requests;
create trigger reverse_team_verification_on_rejection
after update of status on public.owner_requests
for each row
when (old.status is distinct from new.status and new.status = 'not_publishable')
execute function public.reverse_team_verification_on_rejection();
commit;
