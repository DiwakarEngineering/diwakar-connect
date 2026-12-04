-- Diwakar Suite -> Diwakar Connect: every morning, post yesterday's
-- O&M Team Performance (the same table as "Yesterday's Snapshot") into a
-- Diwakar Connect team channel.
--
-- Setup (once):
--   1. In Diwakar Connect: Teams -> the channel's "..." menu -> Incoming webhooks
--      -> Create. Copy the webhook address and the secret.
--   2. Run this file in the Suite's Supabase SQL Editor.
--   3. Save the two values (paste them between the quotes) and run:
--        select app.set_connect_webhook('team_performance', '<webhook address>', '<secret>');
--   4. Try it now (posts the latest day that has records):
--        select app.post_team_performance_to_connect(p_force => true);
--
-- After that it posts by itself every day at 09:10 India time (and tries again
-- at 12:10 if the day's forms weren't in yet; a day is never posted twice).
-- Turn off: update app.connect_webhooks set enabled = false where key = 'team_performance';
-- Check the last post: select * from app.connect_last_post;
--
-- Safe to run more than once.

do $$ begin create extension if not exists pg_net; exception when others then raise notice 'pg_net not available'; end $$;
do $$ begin create extension if not exists pg_cron; exception when others then raise notice 'pg_cron not available'; end $$;

-- Where to post. The secret lives in the app schema, which the website's
-- users can't read (no grants, row level security on, no policies).
create table if not exists app.connect_webhooks (
  key text primary key,
  url text not null check (url like 'https://%/api/hooks/%'),
  secret text not null check (char_length(secret) between 20 and 200),
  enabled boolean not null default true,
  suite_link text default 'https://diwakar-suite.diwakar-mediagroup.workers.dev/operations/team-performance',
  last_posted_for date,
  last_request_id bigint,
  updated_at timestamptz not null default now()
);
alter table app.connect_webhooks enable row level security;
revoke all on table app.connect_webhooks from public, anon, authenticated;

create or replace function app.set_connect_webhook(p_key text, p_url text, p_secret text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into app.connect_webhooks (key, url, secret, enabled)
  values (p_key, btrim(p_url), btrim(p_secret), true)
  on conflict (key) do update set url = excluded.url, secret = excluded.secret, enabled = true, updated_at = now();
  return 'Saved. Diwakar Connect webhook "' || p_key || '" is on.';
end;
$$;
revoke all on function app.set_connect_webhook(text, text, text) from public, anon, authenticated;

-- One day's records as a Diwakar Connect table card (null when the day has no records).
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
           case when t.total_score >= 70 then 'Good' when t.total_score >= 55 then 'Average' else 'Critical' end as band,
           btrim(coalesce(t.remarks, '')) as remarks
    from public.om_tech_scores t
    join public.sites s on s.id = t.site_id
    where t.deleted_at is null and t.score_date = p_day
  ),
  best as (select technician, site, total_score from r order by total_score desc, technician limit 1)
  select case when not exists (select 1 from r) then null else jsonb_strip_nulls(jsonb_build_object(
    'type', 'table',
    'title', 'O&M Team Performance',
    'subtitle', to_char(p_day, 'DD Mon YYYY') || ' · ' || trim(to_char(p_day, 'Day')),
    'summary', jsonb_build_array(
      jsonb_build_object('label', 'Technicians', 'value', (select count(*) from r)::text),
      jsonb_build_object('label', 'Average score', 'value', (select round(avg(total_score), 1) from r)::text || '%'),
      jsonb_build_object('label', 'Best technician', 'value', (select technician || ' (' || total_score || ')' from best)),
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

-- Post one day (default: yesterday, India time). Skips a day already posted unless p_force => true.
-- With p_force and no day given, posts the latest day that has records.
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
  v_text := '📊 O&M Team Performance for ' || to_char(v_day, 'DD Mon YYYY') || ': average '
            || (v_card -> 'summary' -> 1 ->> 'value') || ' across ' || (v_card -> 'summary' -> 0 ->> 'value') || ' technicians.';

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

-- What Diwakar Connect answered to the last post (200 = posted).
do $$
begin
  execute $v$
    create or replace view app.connect_last_post as
    select w.key, w.last_posted_for, r.status_code, left(r.content::text, 300) as answer, r.error_msg, r.created
    from app.connect_webhooks w
    left join net._http_response r on r.id = w.last_request_id
  $v$;
  revoke all on app.connect_last_post from public, anon, authenticated;
exception when others then
  raise notice 'pg_net not available; app.connect_last_post not created';
end $$;

-- Every day at 09:10 India time (03:40 UTC), after the morning sheet sync, and again
-- at 12:10 (06:40 UTC) in case the forms came in late. A posted day is skipped.
do $$
begin
  perform cron.unschedule('connect-team-performance') where exists (select 1 from cron.job where jobname = 'connect-team-performance');
  perform cron.schedule('connect-team-performance', '40 3,6 * * *', 'select app.post_team_performance_to_connect()');
exception when others then
  raise notice 'pg_cron not available; the daily post is not scheduled';
end $$;
