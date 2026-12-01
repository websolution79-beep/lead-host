alter table public.team_video_calls
  add column guest_name text,
  add column guest_phone text,
  add constraint team_video_manual_guest_contact check (
    (guest_name is null and guest_phone is null)
    or (
      owner_request_id is null and guest_name is not null and guest_phone is not null
      and char_length(btrim(guest_name)) between 1 and 161
      and char_length(guest_phone) <= 32
      and guest_phone ~ '^\+?[0-9() .-]+$'
      and char_length(regexp_replace(guest_phone, '[^0-9]', '', 'g')) between 6 and 17
    )
  );
