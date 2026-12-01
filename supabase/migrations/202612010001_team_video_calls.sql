create extension if not exists btree_gist with schema extensions;
set local search_path = public, extensions;

create table public.team_video_hosts (
  member_id uuid primary key references public.team_members(id) on delete cascade,
  enabled boolean not null default false,
  google_subject text unique,
  google_calendar_id text,
  google_refresh_secret text
);

create table public.team_video_calls (
  id uuid primary key,
  member_id uuid references public.team_members(id) on delete set null,
  owner_request_id uuid references public.owner_requests(id) on delete set null,
  guest_email text not null,
  starts_at timestamptz not null,
  next_starts_at timestamptz,
  status text not null check (status in ('creating','confirmed','moving','cancelling','cancelled')),
  meet_url text,
  operation_id uuid not null,
  lease_until timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  occupied tstzmultirange generated always as (
    tstzmultirange(tstzrange(starts_at, ((starts_at at time zone 'UTC') + interval '30 minutes') at time zone 'UTC', '[)')) +
    case when next_starts_at is null then '{}'::tstzmultirange
      else tstzmultirange(tstzrange(next_starts_at, ((next_starts_at at time zone 'UTC') + interval '30 minutes') at time zone 'UTC', '[)')) end
  ) stored,
  check ((status = 'moving') = (next_starts_at is not null)),
  exclude using gist (member_id with =, occupied with &&) where (status <> 'cancelled'),
  exclude using gist (owner_request_id with =, occupied with &&) where (status <> 'cancelled')
);

create index team_video_calls_open_lead on public.team_video_calls(owner_request_id, starts_at desc)
  where status <> 'cancelled';
create index team_video_calls_start on public.team_video_calls(starts_at);

create table public.team_video_call_history (
  id bigint generated always as identity primary key,
  call_id uuid not null references public.team_video_calls(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  status text not null,
  starts_at timestamptz not null,
  next_starts_at timestamptz,
  created_at timestamptz not null default now()
);

create function public.record_team_video_call_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status
    or new.starts_at is distinct from old.starts_at or new.next_starts_at is distinct from old.next_starts_at then
    insert into public.team_video_call_history(call_id, actor_id, status, starts_at, next_starts_at)
    values(new.id, new.updated_by, new.status, new.starts_at, new.next_starts_at);
  end if;
  return new;
end;
$$;
revoke all on function public.record_team_video_call_change() from public, anon, authenticated;
create trigger team_video_calls_history after insert or update on public.team_video_calls
for each row execute function public.record_team_video_call_change();

-- No client may read Google tokens or write appointments directly.
alter table public.team_video_hosts enable row level security;
alter table public.team_video_calls enable row level security;
alter table public.team_video_call_history enable row level security;
revoke all on public.team_video_hosts, public.team_video_calls, public.team_video_call_history from public, anon, authenticated;
grant select, insert, update on public.team_video_hosts, public.team_video_calls to service_role;
