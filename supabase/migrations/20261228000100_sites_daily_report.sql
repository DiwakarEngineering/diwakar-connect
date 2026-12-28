-- Diwakar Connect - the all-sites daily performance report.
--
-- When a daily generation (or insolation) form is sent in Connect, the server keeps that site's
-- figures for the day here. Once all 12 sites are in, it posts the report in the chosen channel;
-- later corrections and insolation readings update the same post. The sums are done on the
-- server (src/lib/site-report.ts); this file only keeps the figures and posts the card.
-- Members have no direct access to these tables: they see the posted report.
-- Additive and safe to run more than once.

create table if not exists public.site_day_readings (
  report_date date not null,
  site text not null check (site ~ '^[a-z-]{1,40}$'),
  -- The form's post in the channel: a deleted post no longer counts.
  message_id uuid not null references public.messages (id) on delete cascade,
  reading jsonb not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (report_date, site)
);
create index if not exists site_day_readings_message_idx on public.site_day_readings (message_id);

create table if not exists public.site_day_insolation (
  report_date date not null,
  site text not null check (site ~ '^[a-z-]{1,40}$'),
  value numeric not null check (value >= 0),
  message_id uuid references public.messages (id) on delete set null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (report_date, site)
);

-- Where the report is posted: one channel, through a webhook only the server uses. It is listed
-- under the channel's Incoming webhooks; removing it there stops the report.
create table if not exists public.site_report_channel (
  only_one boolean primary key default true check (only_one),
  webhook_id uuid not null references public.incoming_webhooks (id) on delete cascade
);

alter table public.site_day_readings enable row level security;
alter table public.site_day_insolation enable row level security;
alter table public.site_report_channel enable row level security;
revoke all on table public.site_day_readings, public.site_day_insolation, public.site_report_channel from anon, authenticated;

-- Chooses the channel (administrators, through the service key).
create or replace function public.set_site_report_channel(p_conversation_id uuid, p_user_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_old uuid;
begin
  if not exists (select 1 from public.conversations c join public.channels ch on ch.id = c.channel_id where c.id = p_conversation_id and ch.archived_at is null) then
    raise exception 'Channel not found' using errcode = '22023';
  end if;
  select w.id into v_id from public.site_report_channel s join public.incoming_webhooks w on w.id = s.webhook_id
   where w.conversation_id = p_conversation_id and w.revoked_at is null;
  if v_id is not null then
    return v_id;
  end if;
  select webhook_id into v_old from public.site_report_channel;
  -- The hash is of a secret nobody has: only post_site_report() can post through it.
  insert into public.incoming_webhooks (conversation_id, name, secret_hash, created_by)
  values (p_conversation_id, 'Sites daily report', encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'), p_user_id)
  returning id into v_id;
  insert into public.site_report_channel (only_one, webhook_id) values (true, v_id)
  on conflict (only_one) do update set webhook_id = excluded.webhook_id;
  update public.incoming_webhooks set revoked_at = now() where id = v_old and revoked_at is null;
  insert into public.audit_logs (actor_id, action, target_type, target_id, metadata)
  values (p_user_id, 'site_report.channel_set', 'conversation', p_conversation_id::text, jsonb_build_object('webhook_id', v_id));
  return v_id;
end;
$$;

-- Keeps what one filled form says. Returns the days whose report may have changed (two when a
-- correction moved the entry to another day).
create or replace function public.save_site_reading(p_message_id uuid, p_date date, p_reading jsonb default null, p_insolation jsonb default '[]'::jsonb)
returns setof date
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_days date[] := array[p_date];
  v_site text := p_reading ->> 'site';
begin
  with moved as (
    delete from public.site_day_readings r
     where r.message_id = p_message_id and (r.report_date <> p_date or r.site is distinct from v_site)
    returning r.report_date
  ), moved_sun as (
    delete from public.site_day_insolation i
     where i.message_id = p_message_id
       and (i.report_date <> p_date or not exists (select 1 from jsonb_array_elements(p_insolation) x where x ->> 'site' = i.site and x ->> 'value' is not null))
    returning i.report_date
  )
  select v_days || coalesce(array_agg(d), '{}') into v_days from (select report_date as d from moved union all select report_date from moved_sun) q;

  if v_site is not null then
    insert into public.site_day_readings (report_date, site, message_id, reading)
    values (p_date, v_site, p_message_id, p_reading)
    on conflict (report_date, site) do update
      set message_id = excluded.message_id, reading = excluded.reading, updated_at = clock_timestamp();
  end if;
  insert into public.site_day_insolation (report_date, site, value, message_id)
  select p_date, x ->> 'site', (x ->> 'value')::numeric, p_message_id
    from jsonb_array_elements(p_insolation) x
   where x ->> 'value' is not null
  on conflict (report_date, site) do update
    set value = excluded.value, message_id = excluded.message_id, updated_at = clock_timestamp();
  return query select distinct d from unnest(v_days) as d;
end;
$$;

-- One day's figures, and whether its report is already posted. Null when no channel is chosen.
create or replace function public.site_report_data(p_date date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'posted', exists (
      select 1 from public.message_cards mc join public.messages m on m.id = mc.message_id
       where mc.webhook_id = w.id and mc.card_key = 'sites-daily-' || p_date::text and m.deleted_at is null),
    'readings', coalesce((
      select jsonb_agg(r.reading order by r.site) from public.site_day_readings r
        join public.messages m on m.id = r.message_id
       where r.report_date = p_date and m.deleted_at is null), '[]'::jsonb),
    'insolation', coalesce((
      select jsonb_object_agg(i.site, i.value) from public.site_day_insolation i where i.report_date = p_date), '{}'::jsonb))
  from public.site_report_channel s
  join public.incoming_webhooks w on w.id = s.webhook_id
  where w.revoked_at is null;
$$;

-- Posts a day's report, or updates the one already posted.
create or replace function public.post_site_report(p_date date, p_body text, p_card jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hook public.incoming_webhooks%rowtype;
  v_key text := 'sites-daily-' || p_date::text;
  v_msg uuid;
begin
  select w.* into v_hook from public.site_report_channel s join public.incoming_webhooks w on w.id = s.webhook_id
    join public.conversations c on c.id = w.conversation_id
    join public.channels ch on ch.id = c.channel_id
    join public.teams t on t.id = ch.team_id
   where w.revoked_at is null and ch.archived_at is null and t.archived_at is null;
  if v_hook.id is null then
    return null;
  end if;
  perform public.check_table_card(p_card);
  -- Two sites sent at the same moment must not make two posts.
  perform pg_advisory_xact_lock(hashtext(v_key));

  select mc.message_id into v_msg from public.message_cards mc join public.messages m on m.id = mc.message_id
   where mc.webhook_id = v_hook.id and mc.card_key = v_key and m.deleted_at is null;
  if v_msg is not null then
    update public.message_cards set payload = p_card where message_id = v_msg and payload is distinct from p_card;
    if found then
      update public.messages set body = left(p_body, 8000), edited_at = now() where id = v_msg;
    end if;
    return v_msg;
  end if;

  delete from public.message_cards where webhook_id = v_hook.id and card_key = v_key;
  insert into public.messages (conversation_id, sender_id, kind, body)
  values (v_hook.conversation_id, null, 'user', left(p_body, 8000)) returning id into v_msg;
  insert into public.message_cards (message_id, conversation_id, webhook_id, source, payload, card_key)
  values (v_msg, v_hook.conversation_id, v_hook.id, v_hook.name, p_card, v_key);
  update public.incoming_webhooks set last_used_at = now(), post_count = post_count + 1 where id = v_hook.id;
  return v_msg;
end;
$$;

revoke execute on function public.set_site_report_channel(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.save_site_reading(uuid, date, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.site_report_data(date) from public, anon, authenticated;
revoke execute on function public.post_site_report(date, text, jsonb) from public, anon, authenticated;
grant execute on function public.set_site_report_channel(uuid, uuid) to service_role;
grant execute on function public.save_site_reading(uuid, date, jsonb, jsonb) to service_role;
grant execute on function public.site_report_data(date) to service_role;
grant execute on function public.post_site_report(date, text, jsonb) to service_role;
