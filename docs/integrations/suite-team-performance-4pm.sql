-- Diwakar Suite -> Diwakar Connect, update:
--   * posts yesterday's O&M Team Performance every day at 4:00 PM India time
--     (10:30 UTC) instead of 09:10 / 12:10;
--   * the message above the table now reads like a short note to the team and
--     says it is a system-generated report.
--
-- Run this in the Suite's Supabase SQL Editor (after the first file,
-- 20261204000001_connect_team_performance.sql). Safe to run more than once.
-- Your saved webhook address and secret are kept.
--
-- Want 4:00 AM instead? Change '30 10 * * *' below to '30 22 * * *'
-- (22:30 UTC = 4:00 AM India time) and run it again.

create or replace function app.post_team_performance_to_connect(p_day date default null, p_force boolean default false)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hook app.connect_webhooks%rowtype;
  v_day date := coalesce(p_day, (now() at time zone 'Asia/Kolkata')::date - 1);
  v_card jsonb;
  v_text text;
  v_req bigint;
begin
  select * into v_hook from app.connect_webhooks where key = 'team_performance';
  if v_hook.key is null then
    return 'Not set up yet: run app.set_connect_webhook(''team_performance'', ''<address>'', ''<secret>'').';
  end if;
  if not v_hook.enabled then
    return 'Turned off.';
  end if;
  if p_force and p_day is null and not exists (select 1 from public.om_tech_scores where deleted_at is null and score_date = v_day) then
    select max(score_date) into v_day from public.om_tech_scores where deleted_at is null and score_date <= v_day;
  end if;
  if not p_force and v_hook.last_posted_for is not null and v_hook.last_posted_for >= v_day then
    return 'Already posted for ' || to_char(v_day, 'DD Mon YYYY') || '.';
  end if;

  v_card := app.team_performance_card(v_day, v_hook.suite_link);
  if v_card is null then
    return 'No technician records for ' || coalesce(to_char(v_day, 'DD Mon YYYY'), 'that day') || ', nothing posted.';
  end if;

  -- The note shown above the table.
  v_text := 'Dear Team,' || chr(10)
         || 'Please find below the O&M Team Performance report for ' || to_char(v_day, 'FMDay, DD Mon YYYY') || '.' || chr(10)
         || '📊 Average score ' || (v_card -> 'summary' -> 1 ->> 'value') || ' across ' || (v_card -> 'summary' -> 0 ->> 'value')
         || ' technicians · Best: ' || (v_card -> 'summary' -> 2 ->> 'value')
         || ' · Critical (below 55): ' || (v_card -> 'summary' -> 3 ->> 'value') || '.' || chr(10)
         || 'This is a system-generated report from Diwakar Suite. Use Snapshot or Excel under the table to save the full report.';

  select net.http_post(
    url := v_hook.url,
    body := jsonb_build_object('text', v_text, 'card', v_card),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_hook.secret),
    timeout_milliseconds := 15000
  ) into v_req;

  update app.connect_webhooks set last_posted_for = greatest(coalesce(last_posted_for, v_day), v_day), last_request_id = v_req, updated_at = now()
  where key = 'team_performance';
  return 'Sent ' || to_char(v_day, 'DD Mon YYYY') || ' (' || jsonb_array_length(v_card -> 'rows') || ' rows). Check the result: select * from app.connect_last_post;';
end;
$$;
revoke all on function app.post_team_performance_to_connect(date, boolean) from public, anon, authenticated;

-- Every day at 4:00 PM India time (10:30 UTC). A day already posted is skipped.
do $$
begin
  perform cron.unschedule('connect-team-performance') where exists (select 1 from cron.job where jobname = 'connect-team-performance');
  perform cron.schedule('connect-team-performance', '30 10 * * *', 'select app.post_team_performance_to_connect()');
exception when others then
  raise notice 'pg_cron not available; the daily post is not scheduled';
end $$;

-- Check the schedule:  select jobname, schedule, active from cron.job where jobname = 'connect-team-performance';
-- Post one now to see the new note (re-posts the latest day):
--   select app.post_team_performance_to_connect(p_force => true);
