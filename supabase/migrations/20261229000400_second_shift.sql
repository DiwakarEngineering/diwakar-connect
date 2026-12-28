-- Diwakar Connect - attendance: a second shift, 12:00 PM to 8:00 PM. HR puts people on it in the
-- register; everyone else stays on the office hours. All other rules are the same: the four late
-- or early messages, half day, leave, working days and holidays.
-- Needs 20261229000300_present_nine_to_eleven.sql. Additive and safe to run more than once.

alter table public.attendance_settings
  add column if not exists shift2_start time not null default '12:00',
  add column if not exists shift2_end time not null default '20:00';

-- Who is on the second shift.
create table if not exists public.attendance_second_shift (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  set_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
create index if not exists attendance_second_shift_user_idx on public.attendance_second_shift (user_id);
create index if not exists attendance_second_shift_set_by_idx on public.attendance_second_shift (set_by);
alter table public.attendance_second_shift enable row level security;
revoke all on table public.attendance_second_shift from public, anon, authenticated;

-- The channel's rules with the times of this person's shift. On the second shift check-in and the
-- half day move with its start (11:00 to 1:00 PM, 4:00 PM), and check-out with its end (6:30 to 9:00 PM).
create or replace function public.attendance_for(p_conversation_id uuid, p_user_id uuid)
returns setof public.attendance_settings
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
  v_in integer;
  v_out integer;
begin
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id;
  if s.conversation_id is null then
    return;
  end if;
  if exists (select 1 from public.attendance_second_shift x where x.conversation_id = p_conversation_id and x.user_id = p_user_id) then
    v_in := extract(epoch from s.shift2_start - s.office_start) / 60;
    v_out := extract(epoch from s.shift2_end - s.office_end) / 60;
    s.checkin_from := public.attendance_minute((extract(epoch from s.checkin_from) / 60)::integer + v_in);
    s.present_until := public.attendance_minute((extract(epoch from s.present_until) / 60)::integer + v_in);
    s.late_until := public.attendance_minute((extract(epoch from s.late_until) / 60)::integer + v_in);
    s.half_day_at := public.attendance_minute((extract(epoch from s.half_day_at) / 60)::integer + v_in);
    s.checkout_from := public.attendance_minute((extract(epoch from s.checkout_from) / 60)::integer + v_out);
    s.checkout_until := public.attendance_minute((extract(epoch from s.checkout_until) / 60)::integer + v_out);
    s.office_start := s.shift2_start;
    s.office_end := s.shift2_end;
  end if;
  return next s;
end;
$$;

-- HR moves someone to the second shift or back. Days already marked stay as they are.
create or replace function public.set_attendance_shift(p_conversation_id uuid, p_user_id uuid, p_second boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
begin
  if not public.can_manage_webhooks(p_conversation_id)
     or not exists (select 1 from public.attendance_settings a where a.conversation_id = p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can change shifts' using errcode = '42501';
  end if;
  if p_second is null or not public.user_can_access_conversation(p_conversation_id, p_user_id) then
    raise exception 'This person isn''t in the attendance channel' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || p_user_id::text, 0));
  if p_second then
    insert into public.attendance_second_shift (conversation_id, user_id, set_by) values (p_conversation_id, p_user_id, auth.uid())
    on conflict (conversation_id, user_id) do nothing;
  else
    delete from public.attendance_second_shift x where x.conversation_id = p_conversation_id and x.user_id = p_user_id;
  end if;
  if not found then
    return;
  end if;
  select * into s from public.attendance_for(p_conversation_id, p_user_id);
  -- Half days still to come move to the new shift's time.
  update public.attendance_notices n set at_time = s.half_day_at
  where n.conversation_id = p_conversation_id and n.user_id = p_user_id and n.kind = 'half_day' and n.cancelled_at is null
    and n.day > (now() at time zone 'Asia/Kolkata')::date;
  perform public.write_audit('attendance.shift_changed', 'profile', p_user_id::text,
    jsonb_build_object('office_start', to_char(s.office_start, 'HH24:MI'), 'office_end', to_char(s.office_end, 'HH24:MI')));
  if p_user_id <> auth.uid() then
    insert into public.notifications (user_id, kind, actor_id, conversation_id, title, body)
    values (p_user_id, 'system', auth.uid(), p_conversation_id,
      'Your shift is now ' || public.attendance_clock(s.office_start) || ' to ' || public.attendance_clock(s.office_end),
      'Mark your attendance between ' || public.attendance_clock(s.checkin_from) || ' and ' || public.attendance_clock(s.late_until) || '.');
  end if;
end;
$$;

-- The functions below are as before, except that each reads the person's own times.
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
  select * into s from public.attendance_for(p_conversation_id, p_user_id) a where a.enabled;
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
  select * into s from public.attendance_for(p_conversation_id, p_user_id) a where a.enabled;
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
  select * into s from public.attendance_for(p_conversation_id, auth.uid()) a where a.enabled;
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
  select * into s from public.attendance_for(n.conversation_id, n.user_id);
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
             'second_shift', x.user_id is not null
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

revoke execute on function public.attendance_for(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.set_attendance_shift(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_attendance_shift(uuid, uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
