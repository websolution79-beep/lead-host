alter table public.team_video_hosts
  add column google_busy_calendar_ids text[],
  add constraint team_video_busy_calendar_count
    check (google_busy_calendar_ids is null or cardinality(google_busy_calendar_ids) between 1 and 20);
