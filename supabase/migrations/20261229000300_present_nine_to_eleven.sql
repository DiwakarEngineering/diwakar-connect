-- Diwakar Connect - attendance: a message between 9:00 and 11:00 AM is Present, and nothing is
-- marked Late any more. The check-in times are set here, not in the rules on the website.
-- Days already marked stay as they are. Needs 20261229000200_half_day_and_leave_days.sql.
-- Safe to run more than once.

alter table public.attendance_settings
  alter column checkin_from set default '09:00',
  alter column present_until set default '11:00',
  alter column late_until set default '11:00';
update public.attendance_settings set
  checkin_from = '09:00', present_until = '11:00', late_until = '11:00',
  -- Check-out can't start before check-in has closed.
  checkout_from = greatest(checkout_from, '11:01'::time), checkout_until = greatest(checkout_until, '11:02'::time);

create or replace function public.attendance_window(s public.attendance_settings, p_user_id uuid, p_day date)
returns table (checkin_from time, present_until time, late_until time, checkout_from time)
language plpgsql
stable
set search_path = ''
as $$
declare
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
    -- 15 minutes after the time given, and never less than on a normal day. Check-in opens an
    -- hour before it, so a message written on the way doesn't count as being there.
    late_until := greatest(s.late_until, public.attendance_minute(v_in + 15));
    present_until := late_until;
    checkin_from := greatest(s.checkin_from, public.attendance_minute(v_in - 60));
  end if;
  if v_out is not null then
    checkout_from := least(s.checkout_from, public.attendance_minute(v_out - 15));
  end if;
  return next;
end;
$$;

-- The check-in times are still accepted, for pages from before this update, but not used.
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
  v_closes time;
  v_days smallint[];
  v_holidays date[];
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only the team''s owners and administrators can change attendance' using errcode = '42501';
  end if;
  select a.enabled, a.late_until into v_was_on, v_closes from public.attendance_settings a where a.conversation_id = p_conversation_id;
  if p_enabled and not coalesce(v_was_on, false) and not public.is_admin() then
    raise exception 'Only an administrator can turn attendance on for a channel' using errcode = '42501';
  end if;
  if p_checkout_enabled and not (coalesce(v_closes, '11:00') < p_checkout_from and p_checkout_from < p_checkout_until) then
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
    conversation_id, enabled, checkout_enabled, checkout_from, checkout_until, work_days, holidays, updated_by,
    office_start, office_end, short_minutes, short_per_month, half_day_at
  ) values (
    p_conversation_id, p_enabled, p_checkout_enabled, p_checkout_from, p_checkout_until, v_days, v_holidays, auth.uid(),
    coalesce(p_office_start, '10:00'), coalesce(p_office_end, '19:00'), coalesce(p_short_minutes, 120), coalesce(p_short_per_month, 4), coalesce(p_half_day_at, '14:00')
  )
  on conflict (conversation_id) do update set
    enabled = excluded.enabled,
    checkout_enabled = excluded.checkout_enabled, checkout_from = excluded.checkout_from, checkout_until = excluded.checkout_until,
    work_days = excluded.work_days, holidays = excluded.holidays, updated_by = excluded.updated_by,
    office_start = coalesce(p_office_start, a.office_start), office_end = coalesce(p_office_end, a.office_end),
    short_minutes = coalesce(p_short_minutes, a.short_minutes), short_per_month = coalesce(p_short_per_month, a.short_per_month),
    half_day_at = coalesce(p_half_day_at, a.half_day_at);

  perform public.write_audit('attendance.settings_changed', 'conversation', p_conversation_id::text, jsonb_build_object(
    'enabled', p_enabled,
    'checkout_enabled', p_checkout_enabled, 'work_days', v_days, 'holidays', cardinality(v_holidays),
    'office_start', p_office_start, 'office_end', p_office_end, 'short_minutes', p_short_minutes, 'short_per_month', p_short_per_month, 'half_day_at', p_half_day_at));
end;
$$;

notify pgrst, 'reload schema';
