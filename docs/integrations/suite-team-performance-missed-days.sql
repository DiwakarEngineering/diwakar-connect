-- Diwakar Suite -> Diwakar Connect: O&M Team Performance, missed days are sent.
--
-- Run this in the SUITE's Supabase SQL Editor (not Connect's). Safe to run more than once.
-- Your saved webhook address and secret are kept.
--
-- Before: one try a day at 4:00 PM, and the day counted as posted even if Connect
-- refused it or the records came in later. Now:
--   * a day is done only when Connect has answered that it is posted;
--   * after 4:00 PM it tries again (4:10, 4:20, then every half hour until 9 PM), and
--     the next days too, up to 7 days back, until the day's records are there;
--   * sending a day again updates its post in the channel, it is not posted twice;
--   * a technician without a total score no longer stops the whole report.
-- It sends the missing days at once and the last table shows what happened.

begin;

create table if not exists app.connect_report_days (
  key text not null,
  day date not null,
  request_id bigint,
  sent_at timestamptz,
  tries integer not null default 0,
  status_code integer,
  answer text,
  delivered_at timestamptz,
  primary key (key, day)
);
alter table app.connect_report_days enable row level security;
revoke all on table app.connect_report_days from public, anon, authenticated;

-- 27 December 2026 and earlier are already in the channel.
insert into app.connect_report_days (key, day, delivered_at, answer)
select 'team_performance', d::date, now(), 'posted before this update'
from generate_series(date '2026-12-20', date '2026-12-27', interval '1 day') d
on conflict (key, day) do nothing;

create or replace function app.team_performance_card(p_day date, p_link text default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with r as (
    select s.name as site, t.technician_name as technician, t.attendance, t.daily_work, t.task_assigned,
           nullif(t.task_status, '—') as task_status, t.form_submit, t.auto_score, t.monthly_review, t.total_score,
           case when t.total_score >= 70 then 'Good' when t.total_score >= 55 then 'Average' when t.total_score is not null then 'Critical' else '' end as band,
           btrim(coalesce(t.remarks, '')) as remarks
    from public.om_tech_scores t
    join public.sites s on s.id = t.site_id
    where t.deleted_at is null and t.score_date = p_day
  ),
  best as (select technician, site, total_score from r where total_score is not null order by total_score desc, technician limit 1)
  select case when not exists (select 1 from r) then null else jsonb_strip_nulls(jsonb_build_object(
    'type', 'table',
    'title', 'O&M Team Performance',
    'subtitle', to_char(p_day, 'DD Mon YYYY') || ' · ' || trim(to_char(p_day, 'Day')),
    'summary', jsonb_build_array(
      jsonb_build_object('label', 'Technicians', 'value', (select count(*) from r)::text),
      jsonb_build_object('label', 'Average score', 'value', coalesce((select round(avg(total_score), 1) from r)::text || '%', '-')),
      jsonb_build_object('label', 'Best technician', 'value', coalesce((select left(technician, 60) || ' (' || total_score || ')' from best), '-')),
      jsonb_build_object('label', 'Critical (below 55)', 'value', (select count(*) from r where total_score < 55)::text)
    ),
    'columns', jsonb_build_array(
      jsonb_build_object('header', 'Site'),
      jsonb_build_object('header', 'Technician'),
      jsonb_build_object('header', 'Attendance /20', 'align', 'right'),
      jsonb_build_object('header', 'Daily work /25', 'align', 'right'),
      jsonb_build_object('header', 'Task assigned /10', 'align', 'right'),
      jsonb_build_object('header', 'Task status'),
      jsonb_build_object('header', 'Form submit /25', 'align', 'right'),
      jsonb_build_object('header', 'Auto /80', 'align', 'right'),
      jsonb_build_object('header', 'Monthly /20', 'align', 'right'),
      jsonb_build_object('header', 'Total /100', 'align', 'right'),
      jsonb_build_object('header', 'Band'),
      jsonb_build_object('header', 'Remarks')
    ),
    'rows', (select jsonb_agg(jsonb_build_array(
               site, technician, attendance::text, daily_work::text, task_assigned::text, coalesce(task_status, ''),
               form_submit::text, auto_score::text, coalesce(monthly_review::text, ''), total_score::text, band, left(remarks, 900))
             order by site, technician) from r),
    'tones', jsonb_build_object('Good', 'good', 'Average', 'warn', 'Critical', 'bad'),
    'footer', 'Scored out of 100 from the technicians'' daily form · Monthly marks are added at month end',
    'link', case when p_link like 'https://%' then jsonb_build_object('label', 'Open in Suite', 'url', p_link) end
  )) end;
$$;
revoke all on function app.team_performance_card(date, text) from public, anon, authenticated;

-- What Connect answered to the posts still open.
create or replace function app.read_connect_answers()
returns void
language sql
security definer
set search_path = ''
as $$
  update app.connect_report_days d
     set status_code = r.status_code,
         answer = left(coalesce(r.error_msg, r.content::text, ''), 300),
         delivered_at = case when r.status_code between 200 and 299 then now() end
    from net._http_response r
   where r.id = d.request_id and d.delivered_at is null;
$$;
revoke all on function app.read_connect_answers() from public, anon, authenticated;

-- Send one day.
create or replace function app.send_team_performance_day(p_day date)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hook app.connect_webhooks%rowtype;
  v_card jsonb;
  v_text text;
  v_req bigint;
begin
  select * into v_hook from app.connect_webhooks where key = 'team_performance';
  v_card := app.team_performance_card(p_day, v_hook.suite_link);
  if v_card is null then
    insert into app.connect_report_days as d (key, day, answer) values ('team_performance', p_day, 'No technician records in the Suite for this day')
    on conflict (key, day) do update set answer = excluded.answer where d.delivered_at is null;
    return 'No technician records for ' || to_char(p_day, 'DD Mon YYYY') || ', nothing posted.';
  end if;

  v_text := 'Dear Team,' || chr(10)
         || 'Please find below the O&M Team Performance report for ' || to_char(p_day, 'FMDay, DD Mon YYYY') || '.' || chr(10)
         || '📊 Average score ' || (v_card -> 'summary' -> 1 ->> 'value') || ' across ' || (v_card -> 'summary' -> 0 ->> 'value')
         || ' technicians · Best: ' || (v_card -> 'summary' -> 2 ->> 'value')
         || ' · Critical (below 55): ' || (v_card -> 'summary' -> 3 ->> 'value') || '.' || chr(10)
         || 'This is a system-generated report from Diwakar Suite. Use Snapshot or Excel under the table to save the full report.';

  select net.http_post(
    url := v_hook.url,
    body := jsonb_build_object('text', v_text, 'card', v_card, 'key', 'team-performance-' || to_char(p_day, 'YYYY-MM-DD')),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_hook.secret),
    timeout_milliseconds := 30000
  ) into v_req;

  insert into app.connect_report_days as d (key, day, request_id, sent_at, tries)
  values ('team_performance', p_day, v_req, now(), 1)
  on conflict (key, day) do update
    set request_id = excluded.request_id, sent_at = excluded.sent_at, tries = d.tries + 1, status_code = null, answer = null, delivered_at = null;
  update app.connect_webhooks
     set last_posted_for = greatest(coalesce(last_posted_for, p_day), p_day), last_request_id = v_req, updated_at = now()
   where key = 'team_performance';
  return 'Sent ' || to_char(p_day, 'DD Mon YYYY') || ' (' || jsonb_array_length(v_card -> 'rows') || ' rows).';
end;
$$;
revoke all on function app.send_team_performance_day(date) from public, anon, authenticated;

-- No day given: every day of the last 7 that Connect hasn't confirmed yet.
-- A day given: that day. p_force: also when it is already posted (its post is updated).
create or replace function app.post_team_performance_to_connect(p_day date default null, p_force boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_yesterday date := (now() at time zone 'Asia/Kolkata')::date - 1;
  v_first date := coalesce(p_day, v_yesterday - 6);
  v_last date := coalesce(p_day, v_yesterday);
  v_day date;
  v_seen app.connect_report_days%rowtype;
  v_out text[] := '{}';
begin
  if not exists (select 1 from app.connect_webhooks where key = 'team_performance') then
    return 'Not set up yet: run app.set_connect_webhook(''team_performance'', ''<address>'', ''<secret>'').';
  end if;
  if not exists (select 1 from app.connect_webhooks where key = 'team_performance' and enabled) then
    return 'Turned off.';
  end if;
  perform app.read_connect_answers();
  if p_force and p_day is null then
    select max(score_date) into v_first from public.om_tech_scores where deleted_at is null and score_date <= v_yesterday;
    v_last := v_first;
  end if;

  for v_day in select d::date from generate_series(v_first::timestamp, v_last::timestamp, interval '1 day') d loop
    select * into v_seen from app.connect_report_days where key = 'team_performance' and day = v_day;
    if not p_force and v_seen.delivered_at is not null then
      if p_day is not null then
        v_out := v_out || ('Already posted for ' || to_char(v_day, 'DD Mon YYYY') || '.');
      end if;
      continue;
    end if;
    -- Sent a moment ago: wait for the answer.
    if not p_force and v_seen.status_code is null and v_seen.answer is null and v_seen.sent_at > now() - interval '5 minutes' then
      continue;
    end if;
    begin
      v_out := v_out || app.send_team_performance_day(v_day);
    exception when others then
      -- One bad day doesn't stop the others.
      insert into app.connect_report_days as d (key, day, answer) values ('team_performance', v_day, left('Error in the Suite: ' || sqlerrm, 300))
      on conflict (key, day) do update set answer = excluded.answer;
      v_out := v_out || ('Error for ' || to_char(v_day, 'DD Mon YYYY') || ': ' || sqlerrm);
    end;
  end loop;
  return case when cardinality(v_out) = 0 then 'Everything is posted.' else array_to_string(v_out, ' ') end;
end;
$$;
revoke all on function app.post_team_performance_to_connect(date, boolean) from public, anon, authenticated;

-- What happened, in words (only for the SQL Editor).
create or replace function app.connect_report_check()
returns table (what text, result text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_yesterday date := (now() at time zone 'Asia/Kolkata')::date - 1;
begin
  perform app.read_connect_answers();
  return query
    select 'Report for ' || to_char(d.day, 'DD Mon YYYY'),
           (select count(*) from public.om_tech_scores t where t.deleted_at is null and t.score_date = d.day)::text || ' technician records in the Suite. '
           || case when s.delivered_at is not null then 'Posted in Connect.'
                   when s.status_code is not null then 'Connect refused it (' || s.status_code || '): ' || coalesce(s.answer, '')
                   when s.answer is not null then s.answer
                   when s.sent_at is not null then 'Sent, no answer yet.'
                   else 'Not sent.' end
      from (select x::date as day from generate_series((v_yesterday - 3)::timestamp, v_yesterday::timestamp, interval '1 day') x) d
      left join app.connect_report_days s on s.key = 'team_performance' and s.day = d.day
     order by d.day;
  return query
    select 'Latest day with technician records'::text, coalesce(to_char(max(t.score_date), 'DD Mon YYYY'), 'none')
      from public.om_tech_scores t where t.deleted_at is null;
  return query
    select 'Sending to'::text, split_part(w.url, '/', 3) || case when w.enabled then '' else ' (turned off)' end
      from app.connect_webhooks w where w.key = 'team_performance';
  begin
    return query execute $q$
      select 'Timer run ' || to_char(r.start_time at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), r.status || ': ' || left(coalesce(r.return_message, ''), 300)
        from cron.job_run_details r
       where r.command like '%post_team_performance_to_connect%'
       order by r.start_time desc limit 4 $q$;
  exception when others then
    return query select 'Timer runs'::text, 'could not be read: ' || sqlerrm;
  end;
end;
$$;
revoke all on function app.connect_report_check() from public, anon, authenticated;

-- 4:00 PM India time (10:30 UTC), then the tries after it.
do $$
begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('connect-team-performance', 'connect-team-performance-retry');
  perform cron.schedule('connect-team-performance', '30,40,50 10 * * *', 'select app.post_team_performance_to_connect()');
  perform cron.schedule('connect-team-performance-retry', '0,30 11-15 * * *', 'select app.post_team_performance_to_connect()');
exception when others then
  raise notice 'pg_cron not available; the daily post is not scheduled: %', sqlerrm;
end $$;

-- Send what is missing now.
select app.post_team_performance_to_connect();

commit;

-- Give Connect a few seconds to answer, then show what happened.
select pg_sleep(12);
select * from app.connect_report_check();
