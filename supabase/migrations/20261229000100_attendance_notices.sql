-- Diwakar Connect - attendance notices: coming late, leaving early, half day and leave.
--
-- A member writes the notice in the attendance channel (the app has a ready message for
-- each) and the register is marked from it:
--   Coming late on 29 Dec 2026. I will reach the office at 12:00 PM. Reason: ...
--   Leaving early on 29 Dec 2026. I will leave the office at 5:00 PM. Reason: ...
--   Half day on 29 Dec 2026, first half off. Reason: ...
--   Leave from 29 Dec 2026 to 31 Dec 2026. Reason: ...
-- Coming late and leaving early share one monthly allowance (4 times, up to 2 hours each).
-- A notice that can't be counted is not marked and only its sender is told why.
-- Needs 20261226000100_attendance.sql. Additive and safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Office hours and the allowance, the half day, and the notices
-- ---------------------------------------------------------------------------
alter table public.attendance_settings
  add column if not exists office_start time not null default '10:00',
  add column if not exists office_end time not null default '19:00',
  add column if not exists short_minutes smallint not null default 120,
  add column if not exists short_per_month smallint not null default 4;
alter table public.attendance_settings drop constraint if exists attendance_office_hours;
alter table public.attendance_settings add constraint attendance_office_hours
  check (office_end - office_start >= interval '4 hours' and short_minutes between 15 and 240 and short_per_month between 0 and 31);

alter table public.attendance_records drop constraint if exists attendance_records_status_check;
alter table public.attendance_records add constraint attendance_records_status_check
  check (status in ('present', 'late', 'half_day', 'leave', 'absent'));

create table if not exists public.attendance_notices (
  id uuid primary key default gen_random_uuid(),
  -- One message can give several days of leave: they share the batch.
  batch_id uuid not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  message_id uuid references public.messages (id) on delete set null,
  day date not null,
  kind text not null check (kind in ('late_in', 'early_out', 'half_day', 'leave')),
  -- When the person comes in or leaves; empty for leave.
  at_time time,
  -- The half that is off.
  half text check (half in ('first', 'second')),
  reason text check (reason is null or char_length(reason) <= 300),
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint attendance_notice_shape check ((kind = 'leave') = (at_time is null) and (kind = 'half_day') = (half is not null))
);
create unique index if not exists attendance_notices_one_each on public.attendance_notices (user_id, day, kind) where cancelled_at is null;
create index if not exists attendance_notices_conversation_idx on public.attendance_notices (conversation_id, day desc);
create index if not exists attendance_notices_message_idx on public.attendance_notices (message_id);

alter table public.attendance_notices enable row level security;
revoke all on table public.attendance_notices from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Reading a message
-- ---------------------------------------------------------------------------
-- Minutes after midnight as a time, never past the end of the day.
create or replace function public.attendance_minute(p_minutes integer)
returns time
language sql
immutable
set search_path = ''
as $$ select time '00:00' + make_interval(mins => greatest(0, least(1439, p_minutes))); $$;

-- Null when the text is not a notice; otherwise {kind, day, day_to, at, half, reason} or {error}.
-- It understands the app's messages and the same thing typed by hand ("I will come to office at 12").
create or replace function public.parse_attendance_notice(p_body text, p_today date)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  c_month constant text := '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
  v_text text := btrim(regexp_replace(translate(coalesce(p_body, ''), '’*_', ''''), '\s+', ' ', 'g'));
  v_head text;
  v_start text;
  v_reason text;
  v_kind text;
  v_days date[] := '{}';
  v_day date;
  v_at time;
  v_hour integer;
  v_half text;
  m text[];
begin
  v_head := lower(left(split_part(regexp_replace(v_text, '\mreason\M', E'\x01', 'i'), E'\x01', 1), 300));
  if length(v_text) > length(v_head) then
    v_reason := nullif(btrim(left(regexp_replace(substr(v_text, length(v_head) + 7), '^[\s:=.-]+', ''), 300)), '');
  end if;

  -- What it starts with, after a greeting and "today"/"tomorrow".
  v_start := regexp_replace(v_head, '^((good (morning|afternoon|evening)|gm|hi|hello|hey|dear|sir|madam|ma''?am|all|team|everyone|please note|today|tomorrow|@\S+)[ ,.!:-]*)+', '');
  v_kind := case
    when v_start ~ '^(i ?(will|''ll|am|''m|need|want|would like) )?(to )?(be )?(on |take |taking |for )?(a )?half[ -]?day\M' then 'half_day'
    when v_start ~ '^(i ?(will|''ll|am|''m) )?(be )?(coming|come|reach|reaching) late\M'
      or v_start ~ '^i ?(will|''ll|am|''m) (be )?(late)\M'
      or v_start ~ '^i ?(will|''ll|am|''m) (come|coming|reach|reaching)\M.*\mat \d' then 'late_in'
    when v_start ~ '^(i ?(will|''ll|am|''m) )?(be )?(leaving|leave|going|go)( (the )?(office|home))? early\M' then 'early_out'
    when v_start ~ '^i ?(will|''ll|am|''m) (be )?(leaving|leave|going|go)\M.*\mat \d' then 'early_out'
    when v_start ~ '^(i ?(will|''ll|am|''m) )?(be )?on leave( |$|[.,])'
      or v_start ~ ('^leave (on|from|for) (today|tomorrow|\d)')
      or v_start ~ '^i ?(will|''ll|am|''m|need|want|would like) (to )?(take |taking )?(a |one day |1 day )?leave (on|from|for|today|tomorrow)\M' then 'leave'
  end;
  if v_kind is null then
    return null;
  end if;

  -- "29 to 31 Dec" is "29 dec to 31 dec".
  v_head := regexp_replace(v_head, '(\d)(st|nd|rd|th)\M', '\1', 'g');
  v_head := regexp_replace(v_head, '\m(\d{1,2}) ?(to|-|–) ?(\d{1,2}) ' || c_month, '\1 \4 to \3 \4', 'g');
  if v_head ~ ('\m\d{1,2}( ' || c_month || ')?( \d{4})? ?(,|&|and) ?\d{1,2} ' || c_month) then
    return jsonb_build_object('error', 'Please send one message for each day, or write the first and the last day.');
  end if;
  begin
    for m in select regexp_matches(v_head, '\m(\d{1,2}) ' || c_month || ',?(?: (\d{4})\M)?|\m(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\M|\m(today|tomorrow)\M', 'g') loop
      if m[7] is not null then
        v_day := p_today + (m[7] = 'tomorrow')::integer;
      elsif m[1] is not null then
        v_day := make_date(coalesce(m[3]::integer, extract(year from p_today)::integer),
          (position(m[2] in 'janfebmaraprmayjunjulaugsepoctnovdec') + 2) / 3, m[1]::integer);
        -- No year: in December, "2 Jan" is next year's.
        if m[3] is null and v_day < p_today - 180 then
          v_day := (v_day + interval '1 year')::date;
        end if;
      else
        v_day := make_date(case when length(m[6]) = 2 then 2000 else 0 end + m[6]::integer, m[5]::integer, m[4]::integer);
      end if;
      v_days := v_days || v_day;
    end loop;
  exception when others then
    return jsonb_build_object('error', 'The date isn''t right. Write it like 29 Dec 2026.');
  end;
  if cardinality(v_days) > 2 or (cardinality(v_days) = 2 and v_kind <> 'leave' and v_days[1] <> v_days[2]) then
    return jsonb_build_object('error', 'Please send one message for each day.');
  end if;
  if v_kind = 'leave' and cardinality(v_days) < 2 and v_head ~ '\m([2-9]|\d\d|two|three|four|five|six|seven) days\M' then
    return jsonb_build_object('error', 'Write the first and the last day, like: Leave from 29 Dec 2026 to 31 Dec 2026.');
  end if;
  if cardinality(v_days) = 0 then
    v_days := array[p_today];
  end if;

  if v_kind = 'half_day' then
    v_half := case
      when v_head ~ '\m(first|1st|1) half\M|\mmorning off\M' then 'first'
      when v_head ~ '\m(second|2nd|2) half\M|\mafternoon off\M' then 'second'
    end;
    if v_half is null then
      return jsonb_build_object('error', 'Write which half you are off, like: Half day today, first half off.');
    end if;
  elsif v_kind in ('late_in', 'early_out') then
    m := regexp_match(v_head, '\m(?:at|by) (\d{1,2})(?:[:.](\d{2}))? ?(a\.?m|p\.?m)?\M');
    if m is null or m[1]::integer > 23 or coalesce(m[2]::integer, 0) > 59 then
      return jsonb_build_object('error', case v_kind when 'late_in' then 'Write the time you will come, like: Coming late today at 12 PM.' else 'Write the time you will leave, like: Leaving early today at 5 PM.' end);
    end if;
    v_hour := m[1]::integer;
    if m[3] is null then
      -- "at 5" is the afternoon, "at 11" the morning.
      v_hour := case when v_hour between 1 and 7 then v_hour + 12 else v_hour end;
    elsif v_hour <= 12 then
      v_hour := v_hour % 12 + case when m[3] like 'p%' then 12 else 0 end;
    end if;
    v_at := make_time(v_hour, coalesce(m[2]::integer, 0), 0);
  end if;

  return jsonb_build_object('kind', v_kind, 'day', v_days[1], 'day_to', v_days[cardinality(v_days)], 'at', v_at, 'half', v_half, 'reason', v_reason);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. One person's times on one day: the channel's rules moved by their notices
-- ---------------------------------------------------------------------------
create or replace function public.attendance_window(s public.attendance_settings, p_user_id uuid, p_day date)
returns table (checkin_from time, present_until time, late_until time, checkout_from time)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_start integer := extract(epoch from s.office_start) / 60;
  v_in integer;
  v_out integer;
begin
  checkin_from := s.checkin_from;
  present_until := s.present_until;
  late_until := s.late_until;
  checkout_from := s.checkout_from;
  select max(extract(epoch from n.at_time) / 60) filter (where n.kind = 'late_in' or n.half = 'first'),
         min(extract(epoch from n.at_time) / 60) filter (where n.kind = 'early_out' or n.half = 'second')
    into v_in, v_out
  from public.attendance_notices n
  where n.user_id = p_user_id and n.day = p_day and n.conversation_id = s.conversation_id and n.cancelled_at is null;
  if v_in is not null then
    -- The same minutes of grace as on a normal day. Check-in opens an hour before the time
    -- given, so a message written on the way doesn't count as being there.
    present_until := public.attendance_minute(v_in + greatest(0, (extract(epoch from s.present_until) / 60)::integer - v_start));
    late_until := public.attendance_minute(v_in + greatest(0, (extract(epoch from s.late_until) / 60)::integer - v_start));
    checkin_from := greatest(s.checkin_from, public.attendance_minute(v_in - 60));
  end if;
  if v_out is not null then
    checkout_from := least(s.checkout_from, public.attendance_minute(v_out - 15));
  end if;
  return next;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Recording a notice
-- ---------------------------------------------------------------------------
-- After this moment a notice has been used, and only HR can take it back.
create or replace function public.attendance_notice_used(n public.attendance_notices, s public.attendance_settings, p_local timestamp)
returns boolean
language sql
immutable
set search_path = ''
as $$ select p_local > n.day + coalesce(n.at_time, s.late_until); $$;

-- Takes the mark of a leave or half day off the register again (never one HR has set).
create or replace function public.attendance_unmark(p_user_id uuid, p_day date)
returns void
language plpgsql
set search_path = ''
as $$
begin
  delete from public.attendance_records r
  where r.user_id = p_user_id and r.day = p_day and r.status in ('leave', 'half_day') and r.corrected_by is null and r.check_in_at is null;
  update public.attendance_records r set status = r.check_in_status
  where r.user_id = p_user_id and r.day = p_day and r.status in ('leave', 'half_day') and r.corrected_by is null and r.check_in_status is not null;
end;
$$;

-- Returns null (not a notice), 'refused', or the kind recorded.
create or replace function public.record_attendance_notice(p_conversation_id uuid, p_user_id uuid, p_message_id uuid, p_body text, p_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
  r public.attendance_records%rowtype;
  v_local timestamp := date_trunc('minute', p_at at time zone 'Asia/Kolkata');
  v_today date := v_local::date;
  n jsonb;
  v_kind text;
  v_from date;
  v_to date;
  v_day date;
  v_at time;
  v_mid time;
  v_used integer;
  v_marked integer := 0;
  v_batch uuid := gen_random_uuid();
  v_error text;
begin
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id and a.enabled;
  if s.conversation_id is null then
    return null;
  end if;
  n := public.parse_attendance_notice(p_body, v_today);
  if n is null then
    return null;
  end if;
  v_error := n ->> 'error';
  v_kind := n ->> 'kind';
  v_from := (n ->> 'day')::date;
  v_to := (n ->> 'day_to')::date;
  v_at := (n ->> 'at')::time;
  -- "I will leave at 7" is the end of the day, not leaving early.
  if v_error is null and v_kind = 'early_out' and v_at >= s.office_end then
    return null;
  end if;
  v_mid := s.office_start + (s.office_end - s.office_start) / 2;
  if v_kind = 'half_day' then
    v_at := v_mid;
  end if;

  -- One at a time per person, so two quick messages can't both take the last one of the month.
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || p_user_id::text, 0));

  if v_error is null then
    v_error := case
      when v_from < v_today then 'That day is over. Please contact HR to correct it.'
      when v_to < v_from then 'The last day is before the first day.'
      when v_from > v_today + 90 or v_to > v_from + 30 then 'Write up to 31 days, starting in the next 90 days.'
      when v_kind = 'late_in' and v_at <= s.office_start then
        'The office starts at ' || public.attendance_clock(s.office_start) || ', so this isn''t late. Mark your attendance when you reach the office.'
      when v_kind = 'late_in' and v_at > s.office_start + make_interval(mins => s.short_minutes) then
        'You can come late up to ' || public.attendance_clock(s.office_start + make_interval(mins => s.short_minutes)) || '. After that, send a half day.'
      when v_kind = 'early_out' and v_at < s.office_end - make_interval(mins => s.short_minutes) then
        'You can leave early from ' || public.attendance_clock(s.office_end - make_interval(mins => s.short_minutes)) || '. Before that, send a half day.'
      when v_at is not null and v_local > v_from + v_at + interval '15 minutes' then
        public.attendance_clock(v_at) || ' has passed. Please contact HR.'
    end;
  end if;

  if v_error is null and v_kind in ('late_in', 'early_out') then
    select count(*) into v_used from public.attendance_notices x
    where x.user_id = p_user_id and x.cancelled_at is null and x.kind in ('late_in', 'early_out')
      and date_trunc('month', x.day::timestamp) = date_trunc('month', v_from::timestamp)
      and not (x.day = v_from and x.kind = v_kind);
    if v_used >= s.short_per_month then
      v_error := 'You have already used all ' || s.short_per_month || ' late or early times in ' || to_char(v_from, 'FMMonth') || '. Please contact HR.';
    end if;
  end if;

  if v_error is null then
    for v_day in select g::date from generate_series(v_from::timestamp, v_to::timestamp, interval '1 day') g loop
      continue when not (extract(isodow from v_day)::smallint = any (s.work_days)) or v_day = any (s.holidays);
      select * into r from public.attendance_records a where a.user_id = p_user_id and a.day = v_day for update;
      v_error := case
        when r.corrected_by is not null then 'HR has already set your attendance for ' || to_char(v_day, 'FMDD Mon') || '. Please contact HR.'
        when r.check_out_at is not null then 'You have already checked out for the day. Please contact HR.'
        when r.check_in_at is not null and (v_kind in ('late_in', 'leave') or n ->> 'half' = 'first') then
          'You are already marked at work today. Send a half day or leaving early, or contact HR.'
        when v_kind in ('late_in', 'early_out') and exists (
          select 1 from public.attendance_notices x
          where x.user_id = p_user_id and x.day = v_day and x.cancelled_at is null and x.kind in ('half_day', 'leave')
            and public.attendance_notice_used(x, s, v_local)) then
          'You are already marked on leave or half day for this day. Please contact HR.'
      end;
      exit when v_error is not null;

      -- The newest notice counts. Only coming late and leaving early can be on the same day.
      update public.attendance_notices x set cancelled_at = p_at, cancelled_by = p_user_id
      where x.user_id = p_user_id and x.day = v_day and x.cancelled_at is null
        and (x.kind = v_kind or x.kind in ('half_day', 'leave') or v_kind in ('half_day', 'leave'));
      perform public.attendance_unmark(p_user_id, v_day);

      insert into public.attendance_notices (batch_id, user_id, conversation_id, message_id, day, kind, at_time, half, reason)
      values (v_batch, p_user_id, p_conversation_id, p_message_id, v_day, v_kind, v_at, n ->> 'half', n ->> 'reason');
      if v_kind in ('half_day', 'leave') then
        insert into public.attendance_records (user_id, day, conversation_id, status)
        values (p_user_id, v_day, p_conversation_id, v_kind)
        on conflict (user_id, day) do update set status = excluded.status;
      end if;
      -- Written at the time of leaving: it is the check-out as well.
      if v_day = v_today and s.checkout_enabled and r.check_in_at is not null
         and (v_kind = 'early_out' or n ->> 'half' = 'second') and v_local >= v_day + v_at - interval '15 minutes' then
        update public.attendance_records a set check_out_at = p_at, check_out_message_id = p_message_id
        where a.user_id = p_user_id and a.day = v_day;
      end if;
      v_marked := v_marked + 1;
    end loop;
    if v_error is null and v_marked = 0 then
      v_error := 'The office is closed on that day, so no message is needed.';
    end if;
  end if;

  if v_error is not null then
    -- All or nothing: undo the days before the one that couldn't be marked.
    if v_marked > 0 then
      raise exception using errcode = 'AT001', message = v_error;
    end if;
    perform public.attendance_notice_refused(p_conversation_id, p_user_id, p_message_id, v_error);
    return 'refused';
  end if;
  return v_kind;
end;
$$;

create or replace function public.attendance_notice_refused(p_conversation_id uuid, p_user_id uuid, p_message_id uuid, p_why text)
returns void
language sql
set search_path = ''
as $$
  insert into public.notifications (user_id, kind, conversation_id, message_id, title, body)
  values (p_user_id, 'system', p_conversation_id, p_message_id, 'Your message was not counted for attendance', left(p_why, 280));
$$;

create or replace function public.message_marks_attendance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice text;
begin
  if exists (select 1 from public.attendance_settings a where a.conversation_id = new.conversation_id and a.enabled) then
    begin
      begin
        v_notice := public.record_attendance_notice(new.conversation_id, new.sender_id, new.id, new.body, new.created_at);
      exception when sqlstate 'AT001' then
        v_notice := 'refused';
        perform public.attendance_notice_refused(new.conversation_id, new.sender_id, new.id, sqlerrm);
      end;
      -- "I will come at 12" says where the person will be, not that they are at work now.
      if v_notice is null then
        perform public.record_attendance(new.conversation_id, new.sender_id, new.id, new.created_at);
      end if;
    exception when others then
      -- Attendance must never stop a message from being sent.
      raise warning 'attendance not recorded for message %: %', new.id, sqlerrm;
    end;
  end if;
  return null;
end;
$$;

-- As before, with the person's own times for the day and the check-in of a half day.
create or replace function public.record_attendance(p_conversation_id uuid, p_user_id uuid, p_message_id uuid, p_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
  r public.attendance_records%rowtype;
  v_local timestamp := p_at at time zone 'Asia/Kolkata';
  v_day date := v_local::date;
  -- Whole minutes: 10:15:40 still counts as 10:15.
  v_time time := date_trunc('minute', v_local)::time;
  w record;
  v_status text;
  v_result text;
  v_body text;
begin
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id and a.enabled;
  if s.conversation_id is null then
    return null;
  end if;
  if not (extract(isodow from v_day)::smallint = any (s.work_days)) or v_day = any (s.holidays) then
    return 'day_off';
  end if;
  select * into w from public.attendance_window(s, p_user_id, v_day);

  select * into r from public.attendance_records a where a.user_id = p_user_id and a.day = v_day for update;

  if r.id is null or (r.status = 'half_day' and r.check_in_at is null and r.corrected_by is null) then
    if v_time between w.checkin_from and w.late_until then
      v_status := case when v_time <= w.present_until then 'present' else 'late' end;
      if r.id is not null then
        update public.attendance_records a set check_in_at = p_at, check_in_status = v_status, check_in_message_id = p_message_id where a.id = r.id;
        return v_status;
      end if;
      insert into public.attendance_records (user_id, day, conversation_id, status, check_in_at, check_in_status, check_in_message_id)
      values (p_user_id, v_day, p_conversation_id, v_status, p_at, v_status, p_message_id)
      on conflict (user_id, day) do nothing;
      return case when found then v_status else 'already' end;
    end if;

    -- Not counted: tell only that person, once for each reason a day.
    if v_time < w.checkin_from then
      v_result := 'too_early';
      v_body := 'Check-in opens at ' || public.attendance_clock(w.checkin_from) || '. Please write again between '
        || public.attendance_clock(w.checkin_from) || ' and ' || public.attendance_clock(w.late_until) || '.';
    else
      v_result := 'too_late';
      v_body := 'Check-in closed at ' || public.attendance_clock(w.late_until) || '. Please contact HR if you were at work today.';
    end if;
    insert into public.notifications (user_id, kind, conversation_id, message_id, title, body)
    select p_user_id, 'system', p_conversation_id, p_message_id, 'Your attendance was not marked', v_body
    where not exists (
      select 1 from public.notifications n
      where n.user_id = p_user_id and n.conversation_id = p_conversation_id
        and n.title = 'Your attendance was not marked' and n.body = v_body
        and n.created_at >= (v_day::timestamp at time zone 'Asia/Kolkata')
    );
    return v_result;
  end if;

  -- The first message in the check-out window is the check-out.
  if s.checkout_enabled and r.check_in_at is not null and r.check_out_at is null
     and v_time between w.checkout_from and s.checkout_until then
    update public.attendance_records set check_out_at = p_at, check_out_message_id = p_message_id where id = r.id;
    return 'checked_out';
  end if;
  return 'already';
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. What a member sees
-- ---------------------------------------------------------------------------
-- The times are the caller's own for today, so app versions from before the notices show them right too.
create or replace function public.get_channel_attendance(p_conversation_id uuid, p_since timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
  v_local timestamp := now() at time zone 'Asia/Kolkata';
  v_today date := v_local::date;
  v_since date := (coalesce(p_since, now() - interval '1 day') at time zone 'Asia/Kolkata')::date;
  w record;
begin
  if not public.can_access_conversation(p_conversation_id) then
    return null;
  end if;
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id and a.enabled;
  if s.conversation_id is null then
    return null;
  end if;
  select * into w from public.attendance_window(s, auth.uid(), v_today);
  return jsonb_build_object(
    'day', v_today,
    'day_off', case
      when v_today = any (s.holidays) then 'holiday'
      when not (extract(isodow from v_today)::smallint = any (s.work_days)) then 'weekly_off'
    end,
    'checkin_from', to_char(w.checkin_from, 'HH24:MI'),
    'present_until', to_char(w.present_until, 'HH24:MI'),
    'late_until', to_char(w.late_until, 'HH24:MI'),
    'checkout_from', case when s.checkout_enabled then to_char(w.checkout_from, 'HH24:MI') end,
    'checkout_until', case when s.checkout_enabled then to_char(s.checkout_until, 'HH24:MI') end,
    'can_manage', public.can_manage_webhooks(p_conversation_id),
    -- A half day without a check-in still needs one; 'half_day' is a word older apps don't know.
    'mine', (
      select jsonb_build_object('status', case when r.status = 'half_day' then coalesce(r.check_in_status, 'present') else r.status end,
        'half_day', r.status = 'half_day', 'check_in_at', r.check_in_at, 'check_out_at', r.check_out_at)
      from public.attendance_records r
      where r.user_id = auth.uid() and r.day = v_today
        and not (r.status = 'half_day' and r.check_in_at is null and r.corrected_by is null)
    ),
    'marks', coalesce((
      select jsonb_agg(m) from (
        select r.check_in_message_id as message_id, r.check_in_status as mark, r.check_in_at as at, null::integer as minutes
        from public.attendance_records r
        where r.conversation_id = p_conversation_id and r.day >= v_since and r.check_in_message_id is not null
        union all
        select r.check_out_message_id, 'out', r.check_out_at, (extract(epoch from r.check_out_at - r.check_in_at) / 60)::integer
        from public.attendance_records r
        where r.conversation_id = p_conversation_id and r.day >= v_since and r.check_out_message_id is not null
        order by 3 desc
        limit 2000
      ) m
    ), '[]'::jsonb),
    'rules', jsonb_build_object('office_start', to_char(s.office_start, 'HH24:MI'), 'office_end', to_char(s.office_end, 'HH24:MI'),
      'short_minutes', s.short_minutes, 'short_per_month', s.short_per_month, 'work_days', s.work_days,
      'holidays', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from unnest(s.holidays) h where h >= v_today)),
    -- My notices from the first of this month: what is used, and what is coming.
    'my_notices', coalesce((
      select jsonb_agg(jsonb_build_object('id', n.id, 'batch_id', n.batch_id, 'day', n.day, 'kind', n.kind, 'at', to_char(n.at_time, 'HH24:MI'), 'half', n.half,
        'can_cancel', not public.attendance_notice_used(n, s, v_local)
          and not exists (select 1 from public.attendance_records r where r.user_id = n.user_id and r.day = n.day
            and (r.corrected_by is not null or r.check_out_at is not null or (n.kind = 'late_in' and r.check_in_at is not null)))
        ) order by n.day, n.kind)
      from public.attendance_notices n
      where n.user_id = auth.uid() and n.conversation_id = p_conversation_id and n.cancelled_at is null and n.day >= date_trunc('month', v_today::timestamp)::date
    ), '[]'::jsonb),
    'notice_marks', coalesce((
      select jsonb_agg(m) from (
        select n.message_id, n.kind, min(n.day) as day, max(n.day) as day_to, to_char(min(n.at_time), 'HH24:MI') as at, min(n.half) as half,
          bool_and(n.cancelled_at is not null) as cancelled
        from public.attendance_notices n
        where n.conversation_id = p_conversation_id and n.message_id is not null
          and n.created_at >= (v_since::timestamp at time zone 'Asia/Kolkata')
        group by n.batch_id, n.message_id, n.kind
        order by max(n.created_at) desc
        limit 1000
      ) m
    ), '[]'::jsonb)
  );
end;
$$;

-- The person takes back a notice before its time; the team's owners (HR) can at any time.
-- For several days of leave: this day and the ones after it.
create or replace function public.cancel_attendance_notice(p_notice_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  n public.attendance_notices%rowtype;
  x public.attendance_notices%rowtype;
  s public.attendance_settings%rowtype;
  v_mine boolean;
  v_done integer := 0;
begin
  select * into n from public.attendance_notices a where a.id = p_notice_id;
  v_mine := n.user_id = auth.uid();
  if n.id is null or not public.can_access_conversation(n.conversation_id)
     or not (v_mine or public.can_manage_webhooks(n.conversation_id)) then
    raise exception 'This notice isn''t available' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || n.user_id::text, 0));
  select * into s from public.attendance_settings a where a.conversation_id = n.conversation_id;
  for x in select * from public.attendance_notices a where a.batch_id = n.batch_id and a.day >= n.day and a.cancelled_at is null order by a.day for update loop
    if not public.can_manage_webhooks(n.conversation_id) and (
      public.attendance_notice_used(x, s, now() at time zone 'Asia/Kolkata')
      or exists (select 1 from public.attendance_records r where r.user_id = x.user_id and r.day = x.day
        and (r.corrected_by is not null or r.check_out_at is not null or (x.kind = 'late_in' and r.check_in_at is not null)))) then
      raise exception 'Its time has passed. Please contact HR.' using errcode = '22023';
    end if;
    update public.attendance_notices a set cancelled_at = now(), cancelled_by = auth.uid() where a.id = x.id;
    if x.kind in ('leave', 'half_day') then
      perform public.attendance_unmark(x.user_id, x.day);
    end if;
    v_done := v_done + 1;
  end loop;
  if v_done > 0 and not v_mine then
    perform public.write_audit('attendance.notice_removed', 'profile', n.user_id::text, jsonb_build_object('day', n.day, 'kind', n.kind));
    insert into public.notifications (user_id, kind, actor_id, conversation_id, title, body)
    values (n.user_id, 'system', auth.uid(), n.conversation_id, 'Your attendance message was removed',
      case n.kind when 'late_in' then 'Coming late' when 'early_out' then 'Leaving early' when 'half_day' then 'Half day' else 'Leave' end || ' on ' || to_char(n.day, 'FMDD Mon YYYY') || ' no longer counts.');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. For HR: the rules, the register and corrections
-- ---------------------------------------------------------------------------
-- The new rules are optional, so a website from before this update still saves.
drop function if exists public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[]);
create or replace function public.save_attendance_settings(
  p_conversation_id uuid,
  p_enabled boolean,
  p_checkin_from time,
  p_present_until time,
  p_late_until time,
  p_checkout_enabled boolean,
  p_checkout_from time,
  p_checkout_until time,
  p_work_days smallint[],
  p_holidays date[],
  p_office_start time default null,
  p_office_end time default null,
  p_short_minutes integer default null,
  p_short_per_month integer default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_was_on boolean;
  v_days smallint[];
  v_holidays date[];
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can change attendance' using errcode = '42501';
  end if;
  select a.enabled into v_was_on from public.attendance_settings a where a.conversation_id = p_conversation_id;
  if p_enabled and not coalesce(v_was_on, false) and not public.is_admin() then
    raise exception 'Only an administrator can turn attendance on for a channel' using errcode = '42501';
  end if;
  if not (p_checkin_from < p_present_until and p_present_until <= p_late_until) then
    raise exception 'Check-in times must be in order: opens, present until, late until' using errcode = '22023';
  end if;
  if p_checkout_enabled and not (p_late_until < p_checkout_from and p_checkout_from < p_checkout_until) then
    raise exception 'Check-out must start after check-in closes, and end after it starts' using errcode = '22023';
  end if;
  if coalesce(p_office_end - p_office_start, interval '9 hours') < interval '4 hours' then
    raise exception 'The office must close at least 4 hours after it opens' using errcode = '22023';
  end if;
  if coalesce(p_short_minutes, 120) not between 15 and 240 or coalesce(p_short_per_month, 4) not between 0 and 31 then
    raise exception 'Coming late or leaving early: up to 4 hours, and up to 31 times a month' using errcode = '22023';
  end if;
  select array_agg(distinct d order by d) into v_days from unnest(p_work_days) d where d between 1 and 7;
  if v_days is null then
    raise exception 'Choose at least one working day' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct h order by h), '{}') into v_holidays from unnest(coalesce(p_holidays, '{}')) h where h is not null;
  if cardinality(v_holidays) > 200 then
    raise exception 'Up to 200 holidays' using errcode = '22023';
  end if;

  insert into public.attendance_settings as a (
    conversation_id, enabled, checkin_from, present_until, late_until, checkout_enabled, checkout_from, checkout_until, work_days, holidays, updated_by,
    office_start, office_end, short_minutes, short_per_month
  ) values (
    p_conversation_id, p_enabled, p_checkin_from, p_present_until, p_late_until, p_checkout_enabled, p_checkout_from, p_checkout_until, v_days, v_holidays, auth.uid(),
    coalesce(p_office_start, '10:00'), coalesce(p_office_end, '19:00'), coalesce(p_short_minutes, 120), coalesce(p_short_per_month, 4)
  )
  on conflict (conversation_id) do update set
    enabled = excluded.enabled, checkin_from = excluded.checkin_from, present_until = excluded.present_until, late_until = excluded.late_until,
    checkout_enabled = excluded.checkout_enabled, checkout_from = excluded.checkout_from, checkout_until = excluded.checkout_until,
    work_days = excluded.work_days, holidays = excluded.holidays, updated_by = excluded.updated_by,
    office_start = coalesce(p_office_start, a.office_start), office_end = coalesce(p_office_end, a.office_end),
    short_minutes = coalesce(p_short_minutes, a.short_minutes), short_per_month = coalesce(p_short_per_month, a.short_per_month);

  perform public.write_audit('attendance.settings_changed', 'conversation', p_conversation_id::text, jsonb_build_object(
    'enabled', p_enabled, 'checkin_from', p_checkin_from, 'present_until', p_present_until, 'late_until', p_late_until,
    'checkout_enabled', p_checkout_enabled, 'work_days', v_days, 'holidays', cardinality(v_holidays),
    'office_start', p_office_start, 'office_end', p_office_end, 'short_minutes', p_short_minutes, 'short_per_month', p_short_per_month));
end;
$$;

-- One row per member per day (status is null when the day isn't marked). Days to come are
-- included for the leave already given; the others count as not needed yet.
create or replace function public.attendance_register(p_conversation_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can see the register' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 31 then
    raise exception 'Choose up to one month' using errcode = '22023';
  end if;
  -- One JSON answer, not rows: the API cuts row answers at 1,000, and a month of a company is more.
  return (
    with staff as (
      select p.id, p.display_name as name, d.name as dept, p.created_at
      from public.profiles p
      left join public.departments d on d.id = p.department_id
      where public.user_can_access_conversation(p_conversation_id, p.id)
         -- people who left: keep the days they marked here
         or exists (select 1 from public.attendance_records r where r.user_id = p.id and r.conversation_id = p_conversation_id and r.day between p_from and p_to)
    ), days as (
      select g::date as d from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g
    ), notices as (
      select n.user_id, n.day, jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'at', to_char(n.at_time, 'HH24:MI'), 'half', n.half, 'reason', n.reason) order by n.kind desc) as list
      from public.attendance_notices n
      where n.conversation_id = p_conversation_id and n.cancelled_at is null and n.day between p_from and p_to
      group by n.user_id, n.day
    ), used as (
      -- how often in the month of p_from
      select n.user_id, count(*) as times
      from public.attendance_notices n
      where n.cancelled_at is null and n.kind in ('late_in', 'early_out')
        and n.day >= date_trunc('month', p_from::timestamp)::date and n.day < (date_trunc('month', p_from::timestamp) + interval '1 month')::date
      group by n.user_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', staff.id, 'display_name', staff.name, 'department', staff.dept, 'day', days.d,
             -- weekly offs, holidays, days to come, and days before attendance started here or the person joined
             'day_off', coalesce(not (extract(isodow from days.d)::smallint = any (s.work_days)) or days.d = any (s.holidays), false)
                        or days.d > v_today
                        or days.d < (greatest(s.created_at, staff.created_at) at time zone 'Asia/Kolkata')::date,
             'status', r.status, 'check_in_at', r.check_in_at, 'check_out_at', r.check_out_at,
             'corrected_by_name', c.display_name, 'correction_note', r.correction_note,
             'notices', coalesce(notices.list, '[]'::jsonb), 'short_used', coalesce(used.times, 0), 'short_per_month', s.short_per_month
           ) order by lower(staff.name), staff.id, days.d), '[]'::jsonb)
    from staff
    cross join days
    left join public.attendance_settings s on s.conversation_id = p_conversation_id
    left join public.attendance_records r on r.user_id = staff.id and r.day = days.d
    left join public.profiles c on c.id = r.corrected_by
    left join notices on notices.user_id = staff.id and notices.day = days.d
    left join used on used.user_id = staff.id
  );
end;
$$;

create or replace function public.correct_attendance(p_conversation_id uuid, p_user_id uuid, p_day date, p_status text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.can_manage_webhooks(p_conversation_id)
     or not exists (select 1 from public.attendance_settings a where a.conversation_id = p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can correct attendance' using errcode = '42501';
  end if;
  if not public.user_can_access_conversation(p_conversation_id, p_user_id)
     and not exists (select 1 from public.attendance_records r where r.user_id = p_user_id and r.conversation_id = p_conversation_id) then
    raise exception 'This person isn''t in the attendance channel' using errcode = '22023';
  end if;
  if p_status is null or p_status not in ('present', 'late', 'half_day', 'leave', 'absent') then
    raise exception 'Choose present, late, half day, leave or absent' using errcode = '22023';
  end if;
  if p_day is null or p_day > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Choose today or an earlier day' using errcode = '22023';
  end if;
  if v_note is null then
    raise exception 'Write the reason for the correction' using errcode = '22023';
  end if;

  select r.status into v_old from public.attendance_records r where r.user_id = p_user_id and r.day = p_day for update;
  insert into public.attendance_records as r (user_id, day, conversation_id, status, corrected_by, corrected_at, correction_note)
  values (p_user_id, p_day, p_conversation_id, p_status, auth.uid(), now(), left(v_note, 300))
  on conflict (user_id, day) do update set
    status = excluded.status, corrected_by = excluded.corrected_by, corrected_at = excluded.corrected_at, correction_note = excluded.correction_note;

  perform public.write_audit('attendance.corrected', 'profile', p_user_id::text,
    jsonb_build_object('day', p_day, 'from', coalesce(v_old, 'not marked'), 'to', p_status, 'note', left(v_note, 300)));
  if p_user_id <> auth.uid() then
    insert into public.notifications (user_id, kind, actor_id, conversation_id, title, body)
    values (p_user_id, 'system', auth.uid(), p_conversation_id,
            'Your attendance for ' || to_char(p_day, 'FMDD Mon YYYY') || ' was changed to ' || initcap(replace(p_status, '_', ' ')), left('Reason: ' || v_note, 280));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Who may call what
-- ---------------------------------------------------------------------------
revoke execute on function public.attendance_minute(integer) from public, anon, authenticated;
revoke execute on function public.parse_attendance_notice(text, date) from public, anon, authenticated;
revoke execute on function public.attendance_window(public.attendance_settings, uuid, date) from public, anon, authenticated;
revoke execute on function public.attendance_notice_used(public.attendance_notices, public.attendance_settings, timestamp) from public, anon, authenticated;
revoke execute on function public.attendance_unmark(uuid, date) from public, anon, authenticated;
revoke execute on function public.record_attendance_notice(uuid, uuid, uuid, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.attendance_notice_refused(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.record_attendance(uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.message_marks_attendance() from public, anon, authenticated;
revoke execute on function public.cancel_attendance_notice(uuid) from public, anon;
revoke execute on function public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[], time, time, integer, integer) from public, anon;
grant execute on function public.cancel_attendance_notice(uuid) to authenticated;
grant execute on function public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[], time, time, integer, integer) to authenticated;

notify pgrst, 'reload schema';
