-- Diwakar Connect - attendance: the first message on a working day marks Present, at any time of the
-- day. There is no check-in window, nothing is Late, and check-out isn't recorded any more.
-- The second shift becomes the late hours shift, 11:30 AM to 8:30 PM, by rota: HR chooses who is on
-- it on which weekdays. On other days a person has the office hours. Coming late and leaving early
-- (up to 2 hours, 4 times a month together), half day and leave stay, by the hours of that day.
-- Needs 20261229000400_second_shift.sql. Days already marked stay as they are. Safe to run more than once.

-- The old columns stay, for pages from before this update.
alter table public.attendance_settings
  alter column checkin_from set default '00:00',
  alter column present_until set default '23:59',
  alter column late_until set default '23:59',
  alter column checkout_enabled set default false,
  alter column shift2_start set default '11:30',
  alter column shift2_end set default '20:30';
update public.attendance_settings set checkin_from = '00:00', present_until = '23:59', late_until = '23:59', checkout_enabled = false;
update public.attendance_settings set shift2_start = '11:30', shift2_end = '20:30' where shift2_start = '12:00' and shift2_end = '20:00';

-- 1 = Monday ... 7 = Sunday. Someone who was on the second shift stays on it every day until HR saves the rota.
alter table public.attendance_second_shift add column if not exists days smallint[] not null default '{1,2,3,4,5,6,7}'
  check (cardinality(days) between 1 and 7 and days <@ '{1,2,3,4,5,6,7}'::smallint[]);

-- The channel's rules with the hours of the late shift. The half day moves with its start (3:30 PM).
create or replace function public.attendance_late_hours(s public.attendance_settings)
returns public.attendance_settings
language plpgsql
immutable
set search_path = ''
as $$
begin
  s.half_day_at := public.attendance_minute((extract(epoch from s.half_day_at + (s.shift2_start - s.office_start)) / 60)::integer);
  s.office_start := s.shift2_start;
  s.office_end := s.shift2_end;
  return s;
end;
$$;

-- The channel's rules with the hours a person has on that day.
create or replace function public.attendance_for(p_conversation_id uuid, p_user_id uuid, p_day date)
returns setof public.attendance_settings
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
begin
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id;
  if s.conversation_id is null then
    return;
  end if;
  if exists (select 1 from public.attendance_second_shift x
             where x.conversation_id = p_conversation_id and x.user_id = p_user_id and extract(isodow from p_day)::smallint = any (x.days)) then
    s := public.attendance_late_hours(s);
  end if;
  return next s;
end;
$$;

-- Leave can be taken back until an hour after the office opens; the others until their time.
create or replace function public.attendance_notice_used(n public.attendance_notices, s public.attendance_settings, p_local timestamp)
returns boolean
language sql
immutable
set search_path = ''
as $$ select p_local > n.day + coalesce(n.at_time, s.office_start + interval '1 hour'); $$;

-- Who is on the late shift, for HR.
create or replace function public.get_attendance_rota(p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can see this' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object('start', to_char(s.shift2_start, 'HH24:MI'), 'end', to_char(s.shift2_end, 'HH24:MI'), 'work_days', s.work_days,
      'people', coalesce((
        select jsonb_agg(jsonb_build_object('user_id', p.id, 'display_name', p.display_name, 'days', coalesce(x.days, '{}')) order by lower(p.display_name), p.id)
        from public.profiles p
        left join public.attendance_second_shift x on x.conversation_id = p_conversation_id and x.user_id = p.id
        where public.user_can_access_conversation(p_conversation_id, p.id)
      ), '[]'::jsonb))
    from public.attendance_settings s where s.conversation_id = p_conversation_id
  );
end;
$$;

-- HR saves the whole rota, each person's id with the weekdays: {"...": [1, 4], ...}. Who isn't in it has the office
-- hours every day. Everyone whose days or hours change is told.
create or replace function public.save_attendance_rota(p_conversation_id uuid, p_start time, p_end time, p_people jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
  v_hours_changed boolean;
  c record;
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can change shifts' using errcode = '42501';
  end if;
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id for update;
  if s.conversation_id is null then
    raise exception 'Attendance is off in this channel' using errcode = '22023';
  end if;
  if p_start is null or p_end is null or p_end - p_start < interval '4 hours' then
    raise exception 'The late shift must end at least 4 hours after it starts' using errcode = '22023';
  end if;
  if jsonb_typeof(p_people) is distinct from 'object' then
    raise exception 'Choose who is on the late shift' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_each(p_people) n
             where jsonb_typeof(n.value) <> 'array' or n.value = '[]' or not n.value <@ '[1, 2, 3, 4, 5, 6, 7]'
                or not public.user_can_access_conversation(p_conversation_id, n.key::uuid)) then
    raise exception 'Someone on the late shift isn''t in the attendance channel any more. Open the shifts again.' using errcode = '22023';
  end if;
  v_hours_changed := p_start <> s.shift2_start or p_end <> s.shift2_end;
  update public.attendance_settings a set shift2_start = p_start, shift2_end = p_end, updated_by = auth.uid() where a.conversation_id = p_conversation_id;

  for c in
    with new_days as (
      select n.key::uuid as user_id, array_agg(distinct d::smallint order by d::smallint) as days
      from jsonb_each(p_people) n, jsonb_array_elements_text(n.value) d group by n.key
    ), old_days as (
      select x.user_id, (select array_agg(distinct d order by d) from unnest(x.days) d) as days
      from public.attendance_second_shift x where x.conversation_id = p_conversation_id
    )
    select coalesce(n.user_id, o.user_id) as user_id, n.days, n.days is distinct from o.days as moved
    from new_days n full join old_days o on o.user_id = n.user_id
    where n.days is distinct from o.days or v_hours_changed
  loop
    if c.days is null then
      delete from public.attendance_second_shift x where x.conversation_id = p_conversation_id and x.user_id = c.user_id;
    else
      insert into public.attendance_second_shift as x (conversation_id, user_id, set_by, days) values (p_conversation_id, c.user_id, auth.uid(), c.days)
      on conflict (conversation_id, user_id) do update set days = excluded.days, set_by = excluded.set_by where x.days <> excluded.days;
    end if;
    if c.user_id <> auth.uid() then
      insert into public.notifications (user_id, kind, actor_id, conversation_id, title, body)
      select c.user_id, 'system', auth.uid(), p_conversation_id,
        case when c.days is null then 'You are no longer on the late shift'
          else 'Your late shift: ' || regexp_replace((select string_agg((array['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])[d], ', ' order by d) from unnest(c.days) d), ', ([^,]+)$', ' and \1') end,
        case when c.days is null then 'Your hours are ' || public.attendance_clock(s.office_start) || ' to ' || public.attendance_clock(s.office_end) || ' every day.'
          else public.attendance_clock(p_start) || ' to ' || public.attendance_clock(p_end) || ' on these days, ' || public.attendance_clock(s.office_start) || ' to ' || public.attendance_clock(s.office_end) || ' on the others.' end;
    end if;
  end loop;

  -- Half days still to come move to the hours of their day.
  update public.attendance_notices n set at_time = f.half_day_at
  from public.attendance_notices o
  cross join lateral public.attendance_for(o.conversation_id, o.user_id, o.day) f
  where n.id = o.id and o.conversation_id = p_conversation_id and o.kind = 'half_day' and o.cancelled_at is null
    and o.day > (now() at time zone 'Asia/Kolkata')::date and o.at_time <> f.half_day_at;
  perform public.write_audit('attendance.rota_changed', 'conversation', p_conversation_id::text,
    jsonb_build_object('start', to_char(p_start, 'HH24:MI'), 'end', to_char(p_end, 'HH24:MI'), 'people', p_people));
end;
$$;

-- The first message on a working day, whatever the time.
create or replace function public.record_attendance(p_conversation_id uuid, p_user_id uuid, p_message_id uuid, p_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
  v_day date := (p_at at time zone 'Asia/Kolkata')::date;
begin
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id and a.enabled;
  if s.conversation_id is null then
    return null;
  end if;
  if not (extract(isodow from v_day)::smallint = any (s.work_days)) or v_day = any (s.holidays) then
    return 'day_off';
  end if;
  insert into public.attendance_records as a (user_id, day, conversation_id, status, check_in_at, check_in_status, check_in_message_id)
  values (p_user_id, v_day, p_conversation_id, 'present', p_at, 'present', p_message_id)
  -- On a half day the message shows when the person came; the day stays a half day.
  on conflict (user_id, day) do update set check_in_at = excluded.check_in_at, check_in_status = 'present', check_in_message_id = excluded.check_in_message_id
    where a.status = 'half_day' and a.check_in_at is null and a.corrected_by is null;
  return case when found then 'present' else 'already' end;
end;
$$;

-- The functions below are as before, except that they read the hours of the day and know no check-out.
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
  n := public.parse_attendance_notice(p_body, v_today);
  if n is null then
    return null;
  end if;
  -- The hours the person has on that day.
  select * into s from public.attendance_for(p_conversation_id, p_user_id, coalesce((n ->> 'day')::date, v_today)) a where a.enabled;
  if s.conversation_id is null then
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
  l public.attendance_settings%rowtype;
  v_base public.attendance_settings%rowtype;
begin
  if not public.can_access_conversation(p_conversation_id) then
    return null;
  end if;
  select * into s from public.attendance_for(p_conversation_id, auth.uid(), v_today) a where a.enabled;
  if s.conversation_id is null then
    return null;
  end if;
  select * into v_base from public.attendance_settings a where a.conversation_id = p_conversation_id;
  l := public.attendance_late_hours(v_base);
  return jsonb_build_object(
    'day', v_today,
    'day_off', case
      when v_today = any (s.holidays) then 'holiday'
      when not (extract(isodow from v_today)::smallint = any (s.work_days)) then 'weekly_off'
    end,
    -- Any time of the day; phone apps from before this update read these.
    'checkin_from', '00:00', 'present_until', '23:59', 'late_until', '23:59', 'checkout_from', null, 'checkout_until', null,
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
      'holidays', (select coalesce(jsonb_agg(h order by h), '[]'::jsonb) from unnest(s.holidays) h where h >= v_today),
      -- The hours above are today's. On late_days (1 = Monday) mine are the late ones.
      'late_days', coalesce((select x.days from public.attendance_second_shift x where x.conversation_id = p_conversation_id and x.user_id = auth.uid()), '{}'),
      'normal', jsonb_build_object('office_start', to_char(v_base.office_start, 'HH24:MI'), 'office_end', to_char(v_base.office_end, 'HH24:MI'), 'half_day_at', to_char(v_base.half_day_at, 'HH24:MI')),
      'late', jsonb_build_object('office_start', to_char(l.office_start, 'HH24:MI'), 'office_end', to_char(l.office_end, 'HH24:MI'), 'half_day_at', to_char(l.half_day_at, 'HH24:MI'))),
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
  for x in select * from public.attendance_notices a where a.batch_id = n.batch_id and a.day >= n.day and a.cancelled_at is null order by a.day for update loop
    select * into s from public.attendance_for(x.conversation_id, x.user_id, x.day);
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
             'notices', coalesce(notices.list, '[]'::jsonb), 'short_used', coalesce(used.times, 0), 'short_per_month', s.short_per_month,
             'late_shift', coalesce(extract(isodow from days.d)::smallint = any (x.days), false)
           ) order by lower(staff.name), staff.id, days.d), '[]'::jsonb)
    from staff
    cross join days
    left join public.attendance_settings s on s.conversation_id = p_conversation_id
    left join public.attendance_records r on r.user_id = staff.id and r.day = days.d
    left join public.profiles c on c.id = r.corrected_by
    left join notices on notices.user_id = staff.id and notices.day = days.d
    left join used on used.user_id = staff.id
    left join public.attendance_second_shift x on x.conversation_id = p_conversation_id and x.user_id = staff.id
  );
end;
$$;

-- The check-in and check-out times are still accepted, for pages from before this update, but not used.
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
    conversation_id, enabled, work_days, holidays, updated_by,
    office_start, office_end, short_minutes, short_per_month, half_day_at
  ) values (
    p_conversation_id, p_enabled, v_days, v_holidays, auth.uid(),
    coalesce(p_office_start, '10:00'), coalesce(p_office_end, '19:00'), coalesce(p_short_minutes, 120), coalesce(p_short_per_month, 4), coalesce(p_half_day_at, '14:00')
  )
  on conflict (conversation_id) do update set
    enabled = excluded.enabled,
    work_days = excluded.work_days, holidays = excluded.holidays, updated_by = excluded.updated_by,
    office_start = coalesce(p_office_start, a.office_start), office_end = coalesce(p_office_end, a.office_end),
    short_minutes = coalesce(p_short_minutes, a.short_minutes), short_per_month = coalesce(p_short_per_month, a.short_per_month),
    half_day_at = coalesce(p_half_day_at, a.half_day_at);

  perform public.write_audit('attendance.settings_changed', 'conversation', p_conversation_id::text, jsonb_build_object(
    'enabled', p_enabled,
    'work_days', v_days, 'holidays', cardinality(v_holidays),
    'office_start', p_office_start, 'office_end', p_office_end, 'short_minutes', p_short_minutes, 'short_per_month', p_short_per_month, 'half_day_at', p_half_day_at));
end;
$$;

drop function if exists public.set_attendance_shift(uuid, uuid, boolean);
drop function if exists public.attendance_for(uuid, uuid);
drop function if exists public.attendance_window(public.attendance_settings, uuid, date);

revoke execute on function public.attendance_for(uuid, uuid, date) from public, anon, authenticated;
revoke execute on function public.attendance_late_hours(public.attendance_settings) from public, anon, authenticated;
revoke execute on function public.get_attendance_rota(uuid) from public, anon;
revoke execute on function public.save_attendance_rota(uuid, time, time, jsonb) from public, anon;
grant execute on function public.get_attendance_rota(uuid) to authenticated;
grant execute on function public.save_attendance_rota(uuid, time, time, jsonb) to authenticated;

notify pgrst, 'reload schema';
