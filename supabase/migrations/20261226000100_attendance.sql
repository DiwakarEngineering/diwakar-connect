-- Diwakar Connect - attendance from chat.
--
-- An administrator turns attendance on for one channel (e.g. #attendance). From then on
-- a member's first message there inside the check-in window marks them Present or Late for
-- that day, and a message inside the check-out window records when they left. The time is
-- the server's, in India time; editing or deleting the message later changes nothing.
-- The channel's team owners (HR) set the times, see the register and can correct a day;
-- every correction is logged and the person is told. Additive and safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Rules per channel, and one record per person per day
-- ---------------------------------------------------------------------------
create table if not exists public.attendance_settings (
  conversation_id uuid primary key references public.conversations (id) on delete cascade,
  enabled boolean not null default true,
  checkin_from time not null default '09:00',
  present_until time not null default '10:15',
  late_until time not null default '11:00',
  checkout_enabled boolean not null default true,
  checkout_from time not null default '17:30',
  checkout_until time not null default '20:00',
  -- 1 = Monday ... 7 = Sunday
  work_days smallint[] not null default '{1,2,3,4,5,6}'
    check (cardinality(work_days) between 1 and 7 and work_days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  holidays date[] not null default '{}' check (cardinality(holidays) <= 200),
  updated_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint attendance_checkin_order check (checkin_from < present_until and present_until <= late_until),
  constraint attendance_checkout_order check (not checkout_enabled or (late_until < checkout_from and checkout_from < checkout_until))
);

create table if not exists public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  conversation_id uuid references public.conversations (id) on delete set null,
  status text not null check (status in ('present', 'late', 'leave', 'absent')),
  check_in_at timestamptz,
  -- What the message itself earned (the mark shown on it), kept when HR corrects the day.
  check_in_status text check (check_in_status in ('present', 'late')),
  check_in_message_id uuid references public.messages (id) on delete set null,
  check_out_at timestamptz,
  check_out_message_id uuid references public.messages (id) on delete set null,
  corrected_by uuid references public.profiles (id) on delete set null,
  corrected_at timestamptz,
  correction_note text check (correction_note is null or char_length(correction_note) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, day)
);
create index if not exists attendance_records_conversation_idx on public.attendance_records (conversation_id, day desc);
create index if not exists attendance_records_in_message_idx on public.attendance_records (check_in_message_id);
create index if not exists attendance_records_out_message_idx on public.attendance_records (check_out_message_id);

drop trigger if exists attendance_settings_updated_at on public.attendance_settings;
create trigger attendance_settings_updated_at before update on public.attendance_settings
  for each row execute function public.set_updated_at();
drop trigger if exists attendance_records_updated_at on public.attendance_records;
create trigger attendance_records_updated_at before update on public.attendance_records
  for each row execute function public.set_updated_at();

-- Read and changed only through the functions below.
alter table public.attendance_settings enable row level security;
alter table public.attendance_records enable row level security;
revoke all on table public.attendance_settings, public.attendance_records from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Marking: runs when a message arrives in an attendance channel
-- ---------------------------------------------------------------------------
-- "9:05 AM"
create or replace function public.attendance_clock(p_time time)
returns text
language sql
immutable
set search_path = ''
as $$ select to_char(date '2000-01-01' + p_time, 'FMHH12:MI AM'); $$;

-- Returns what happened: present, late, checked_out, too_early, too_late, day_off, already, or null
-- (not an attendance channel). p_at is the message's own time, set by the server.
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

  select * into r from public.attendance_records a where a.user_id = p_user_id and a.day = v_day for update;

  if r.id is null then
    if v_time between s.checkin_from and s.late_until then
      v_status := case when v_time <= s.present_until then 'present' else 'late' end;
      insert into public.attendance_records (user_id, day, conversation_id, status, check_in_at, check_in_status, check_in_message_id)
      values (p_user_id, v_day, p_conversation_id, v_status, p_at, v_status, p_message_id)
      on conflict (user_id, day) do nothing;
      return case when found then v_status else 'already' end;
    end if;

    -- Not counted: tell only that person, once for each reason a day.
    if v_time < s.checkin_from then
      v_result := 'too_early';
      v_body := 'Check-in opens at ' || public.attendance_clock(s.checkin_from) || '. Please write again between '
        || public.attendance_clock(s.checkin_from) || ' and ' || public.attendance_clock(s.late_until) || '.';
    else
      v_result := 'too_late';
      v_body := 'Check-in closed at ' || public.attendance_clock(s.late_until) || '. Please contact HR if you were at work today.';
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
     and v_time between s.checkout_from and s.checkout_until then
    update public.attendance_records set check_out_at = p_at, check_out_message_id = p_message_id where id = r.id;
    return 'checked_out';
  end if;
  return 'already';
end;
$$;

create or replace function public.message_marks_attendance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.attendance_settings a where a.conversation_id = new.conversation_id and a.enabled) then
    begin
      perform public.record_attendance(new.conversation_id, new.sender_id, new.id, new.created_at);
    exception when others then
      -- Attendance must never stop a message from being sent.
      raise warning 'attendance not recorded for message %: %', new.id, sqlerrm;
    end;
  end if;
  return null;
end;
$$;

drop trigger if exists messages_mark_attendance on public.messages;
create trigger messages_mark_attendance
  after insert on public.messages
  for each row when (new.kind = 'user' and new.sender_id is not null)
  execute function public.message_marks_attendance();

-- ---------------------------------------------------------------------------
-- 3. What a member sees: the rules, their own day, and the marks on messages
-- ---------------------------------------------------------------------------
create or replace function public.get_channel_attendance(p_conversation_id uuid, p_since timestamptz default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.attendance_settings%rowtype;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_since date := (coalesce(p_since, now() - interval '1 day') at time zone 'Asia/Kolkata')::date;
begin
  if not public.can_access_conversation(p_conversation_id) then
    return null;
  end if;
  select * into s from public.attendance_settings a where a.conversation_id = p_conversation_id and a.enabled;
  if s.conversation_id is null then
    return null;
  end if;
  return jsonb_build_object(
    'day', v_today,
    'day_off', case
      when v_today = any (s.holidays) then 'holiday'
      when not (extract(isodow from v_today)::smallint = any (s.work_days)) then 'weekly_off'
    end,
    'checkin_from', to_char(s.checkin_from, 'HH24:MI'),
    'present_until', to_char(s.present_until, 'HH24:MI'),
    'late_until', to_char(s.late_until, 'HH24:MI'),
    'checkout_from', case when s.checkout_enabled then to_char(s.checkout_from, 'HH24:MI') end,
    'checkout_until', case when s.checkout_enabled then to_char(s.checkout_until, 'HH24:MI') end,
    'can_manage', public.can_manage_webhooks(p_conversation_id),
    'mine', (
      select jsonb_build_object('status', r.status, 'check_in_at', r.check_in_at, 'check_out_at', r.check_out_at)
      from public.attendance_records r where r.user_id = auth.uid() and r.day = v_today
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
    ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. For HR (the team's owners) and administrators
-- ---------------------------------------------------------------------------
create or replace function public.get_attendance_settings(p_conversation_id uuid)
returns setof public.attendance_settings
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can see this' using errcode = '42501';
  end if;
  return query select * from public.attendance_settings a where a.conversation_id = p_conversation_id;
end;
$$;

-- Turning attendance on is for administrators: otherwise anyone could make a team of
-- their own and mark attendance there. After that the team's owners (HR) keep the rules.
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
  p_holidays date[]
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
  select array_agg(distinct d order by d) into v_days from unnest(p_work_days) d where d between 1 and 7;
  if v_days is null then
    raise exception 'Choose at least one working day' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct h order by h), '{}') into v_holidays from unnest(coalesce(p_holidays, '{}')) h where h is not null;
  if cardinality(v_holidays) > 200 then
    raise exception 'Up to 200 holidays' using errcode = '22023';
  end if;

  insert into public.attendance_settings as a (
    conversation_id, enabled, checkin_from, present_until, late_until, checkout_enabled, checkout_from, checkout_until, work_days, holidays, updated_by
  ) values (
    p_conversation_id, p_enabled, p_checkin_from, p_present_until, p_late_until, p_checkout_enabled, p_checkout_from, p_checkout_until, v_days, v_holidays, auth.uid()
  )
  on conflict (conversation_id) do update set
    enabled = excluded.enabled, checkin_from = excluded.checkin_from, present_until = excluded.present_until, late_until = excluded.late_until,
    checkout_enabled = excluded.checkout_enabled, checkout_from = excluded.checkout_from, checkout_until = excluded.checkout_until,
    work_days = excluded.work_days, holidays = excluded.holidays, updated_by = excluded.updated_by;

  perform public.write_audit('attendance.settings_changed', 'conversation', p_conversation_id::text, jsonb_build_object(
    'enabled', p_enabled, 'checkin_from', p_checkin_from, 'present_until', p_present_until, 'late_until', p_late_until,
    'checkout_enabled', p_checkout_enabled, 'work_days', v_days, 'holidays', cardinality(v_holidays)));
end;
$$;

-- One row per member per day (status is null when the day isn't marked).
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
      select g::date as d from generate_series(p_from::timestamp, least(p_to, v_today)::timestamp, interval '1 day') g
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', staff.id, 'display_name', staff.name, 'department', staff.dept, 'day', days.d,
             -- weekly offs, holidays, and days before attendance started here or the person joined
             'day_off', coalesce(not (extract(isodow from days.d)::smallint = any (s.work_days)) or days.d = any (s.holidays), false)
                        or days.d < (greatest(s.created_at, staff.created_at) at time zone 'Asia/Kolkata')::date,
             'status', r.status, 'check_in_at', r.check_in_at, 'check_out_at', r.check_out_at,
             'corrected_by_name', c.display_name, 'correction_note', r.correction_note
           ) order by lower(staff.name), staff.id, days.d), '[]'::jsonb)
    from staff
    cross join days
    left join public.attendance_settings s on s.conversation_id = p_conversation_id
    left join public.attendance_records r on r.user_id = staff.id and r.day = days.d
    left join public.profiles c on c.id = r.corrected_by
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
  if p_status is null or p_status not in ('present', 'late', 'leave', 'absent') then
    raise exception 'Choose present, late, leave or absent' using errcode = '22023';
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
            'Your attendance for ' || to_char(p_day, 'FMDD Mon YYYY') || ' was changed to ' || initcap(p_status), left('Reason: ' || v_note, 280));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Who may call what
-- ---------------------------------------------------------------------------
revoke execute on function public.attendance_clock(time) from public, anon, authenticated;
revoke execute on function public.record_attendance(uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.message_marks_attendance() from public, anon, authenticated;
revoke execute on function public.get_channel_attendance(uuid, timestamptz) from public, anon;
revoke execute on function public.get_attendance_settings(uuid) from public, anon;
revoke execute on function public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[]) from public, anon;
revoke execute on function public.attendance_register(uuid, date, date) from public, anon;
revoke execute on function public.correct_attendance(uuid, uuid, date, text, text) from public, anon;
grant execute on function public.get_channel_attendance(uuid, timestamptz) to authenticated;
grant execute on function public.get_attendance_settings(uuid) to authenticated;
grant execute on function public.save_attendance_settings(uuid, boolean, time, time, time, boolean, time, time, smallint[], date[]) to authenticated;
grant execute on function public.attendance_register(uuid, date, date) to authenticated;
grant execute on function public.correct_attendance(uuid, uuid, date, text, text) to authenticated;
