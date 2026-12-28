-- Diwakar Connect - attendance messages: a half day changes over at 2:00 PM (a rule HR can
-- change), leave days can be named ("Leave on 28 and 29 Dec 2026"), and someone HR has set
-- to Present or Late can still send that they are leaving early.
-- Needs 20261229000100_attendance_notices.sql. Additive and safe to run more than once.

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'attendance_settings' and column_name = 'half_day_at') then
    alter table public.attendance_settings add column half_day_at time not null default '14:00';
    -- Half days already sent for today or later move to the new time.
    update public.attendance_notices set at_time = '14:00'
    where kind = 'half_day' and cancelled_at is null and day >= (now() at time zone 'Asia/Kolkata')::date;
  end if;
end;
$$;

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
  v_range boolean;
  v_more text;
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
  -- "28, 29 and 30 Dec" is "28 dec and 29 dec and 30 dec".
  loop
    v_more := regexp_replace(v_head, '\m(\d{1,2}) ?(?:,|&|and|, and) ?(\d{1,2}) ' || c_month, '\1 \3 and \2 \3', 'g');
    exit when v_more = v_head;
    v_head := v_more;
  end loop;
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
  -- "28 to 31 Dec" is every day between; "28 and 31 Dec" only those two.
  v_range := v_head ~ ('\m(to|till|until|upto) (\d|today|tomorrow)| [-–] |[-–] ?\d{1,2} ' || c_month) or v_head !~ '(,|&|\mand\M) ?(\d|today|tomorrow)';
  if v_kind <> 'leave' and cardinality(v_days) > 1 and v_days <> array_fill(v_days[1], array[cardinality(v_days)]) then
    return jsonb_build_object('error', 'Please send one message for each day.');
  end if;
  if cardinality(v_days) > (case when v_range then 2 else 10 end) then
    return jsonb_build_object('error', 'Write the days like: Leave on 28 and 29 Dec 2026, or Leave on 28 to 31 Dec 2026.');
  end if;
  if cardinality(v_days) = 0 and v_head ~ '\m(on|from|leave for) \d{1,2}\M' then
    return jsonb_build_object('error', 'Write the month too, like 29 Dec 2026.');
  end if;
  if v_kind = 'leave' and cardinality(v_days) < 2 and v_head ~ '\m([2-9]|\d\d|two|three|four|five|six|seven) days\M' then
    return jsonb_build_object('error', 'Write the days, like: Leave on 28 and 29 Dec 2026, or Leave on 28 to 31 Dec 2026.');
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

  if not v_range then
    select array_agg(distinct d order by d) into v_days from unnest(v_days) d;
  end if;
  return jsonb_build_object('kind', v_kind, 'day', v_days[1], 'day_to', v_days[cardinality(v_days)],
    -- Only when the days are named one by one.
    'days', case when not v_range and cardinality(v_days) > 1 then to_jsonb(v_days) end, 'at', v_at, 'half', v_half, 'reason', v_reason);
end;
$$;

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
  if v_kind = 'half_day' then
    v_at := s.half_day_at;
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
      continue when n -> 'days' <> 'null'::jsonb and not (n -> 'days' ? v_day::text);
      continue when not (extract(isodow from v_day)::smallint = any (s.work_days)) or v_day = any (s.holidays);
      select * into r from public.attendance_records a where a.user_id = p_user_id and a.day = v_day for update;
      v_error := case
        when r.corrected_by is not null and not (v_kind = 'early_out' and r.status in ('present', 'late')) then 'HR has already set your attendance for ' || to_char(v_day, 'FMDD Mon') || '. Please contact HR.'
        when r.check_out_at is not null then 'You have already checked out for the day. Please contact HR.'
        when r.check_in_at is not null and (v_kind in ('late_in', 'leave') or n ->> 'half' = 'first') then
          'You are already marked at work today. Send a half day or leaving early, or contact HR.'
        when r.corrected_by is null and v_kind in ('late_in', 'early_out') and exists (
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
      'half_day_at', to_char(s.half_day_at, 'HH24:MI'), 'short_minutes', s.short_minutes, 'short_per_month', s.short_per_month, 'work_days', s.work_days,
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
        select n.message_id, n.kind, min(n.day) as day, max(n.day) as day_to, count(*) as days, to_char(min(n.at_time), 'HH24:MI') as at, min(n.half) as half,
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

  -- A leave or half day message that says something else no longer counts for this day.
  update public.attendance_notices n set cancelled_at = now(), cancelled_by = auth.uid()
  where n.user_id = p_user_id and n.day = p_day and n.cancelled_at is null and n.kind in ('leave', 'half_day') and n.kind <> p_status;

  perform public.write_audit('attendance.corrected', 'profile', p_user_id::text,
    jsonb_build_object('day', p_day, 'from', coalesce(v_old, 'not marked'), 'to', p_status, 'note', left(v_note, 300)));
  if p_user_id <> auth.uid() then
    insert into public.notifications (user_id, kind, actor_id, conversation_id, title, body)
    values (p_user_id, 'system', auth.uid(), p_conversation_id,
            'Your attendance for ' || to_char(p_day, 'FMDD Mon YYYY') || ' was changed to ' || initcap(replace(p_status, '_', ' ')), left('Reason: ' || v_note, 280));
  end if;
end;
$$;

-- The new rule is optional, so a website from before this update still saves.
drop function if exists public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[], time, time, integer, integer);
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
  p_short_per_month integer default null,
  p_half_day_at time default null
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
  if p_half_day_at <= p_office_start or p_half_day_at >= p_office_end then
    raise exception 'The half day must start or end during the office hours' using errcode = '22023';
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
    office_start, office_end, short_minutes, short_per_month, half_day_at
  ) values (
    p_conversation_id, p_enabled, p_checkin_from, p_present_until, p_late_until, p_checkout_enabled, p_checkout_from, p_checkout_until, v_days, v_holidays, auth.uid(),
    coalesce(p_office_start, '10:00'), coalesce(p_office_end, '19:00'), coalesce(p_short_minutes, 120), coalesce(p_short_per_month, 4), coalesce(p_half_day_at, '14:00')
  )
  on conflict (conversation_id) do update set
    enabled = excluded.enabled, checkin_from = excluded.checkin_from, present_until = excluded.present_until, late_until = excluded.late_until,
    checkout_enabled = excluded.checkout_enabled, checkout_from = excluded.checkout_from, checkout_until = excluded.checkout_until,
    work_days = excluded.work_days, holidays = excluded.holidays, updated_by = excluded.updated_by,
    office_start = coalesce(p_office_start, a.office_start), office_end = coalesce(p_office_end, a.office_end),
    short_minutes = coalesce(p_short_minutes, a.short_minutes), short_per_month = coalesce(p_short_per_month, a.short_per_month),
    half_day_at = coalesce(p_half_day_at, a.half_day_at);

  perform public.write_audit('attendance.settings_changed', 'conversation', p_conversation_id::text, jsonb_build_object(
    'enabled', p_enabled, 'checkin_from', p_checkin_from, 'present_until', p_present_until, 'late_until', p_late_until,
    'checkout_enabled', p_checkout_enabled, 'work_days', v_days, 'holidays', cardinality(v_holidays),
    'office_start', p_office_start, 'office_end', p_office_end, 'short_minutes', p_short_minutes, 'short_per_month', p_short_per_month, 'half_day_at', p_half_day_at));
end;
$$;

revoke execute on function public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[], time, time, integer, integer, time) from public, anon;
grant execute on function public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[], time, time, integer, integer, time) to authenticated;

notify pgrst, 'reload schema';
