-- Diwakar Connect - channel forms: fill another company app's form (e.g. the
-- Diwakar Suite daily generation form) from inside a team channel, and keep a
-- report card up to date in place.
-- Additive and safe to run more than once.
--
-- How a channel form works:
--   * A team owner (or an administrator) adds a form to a channel: a name and
--     the address of the other app's form endpoint. Connect makes a signing
--     secret, shown once, that the owner pastes into the other app.
--   * Members open the form from the channel (the bar above the messages or the
--     "+" menu). Connect's server asks the other app for the fields, and on
--     submit sends the answers with the member's identity, signed with the
--     secret (HMAC-SHA256), so the other app knows the request is genuine.
--   * The other app saves and calculates, and answers with a short text and,
--     optionally, a table card. Connect posts that in the channel as the
--     member's own message, so everyone sees who filled the form.
--   * Connect has to sign with the secret, so it is stored as is (not hashed).
--     No policy lets anyone read the table; only service-key functions return it.
--
-- Report cards updated in place:
--   * An incoming webhook may send a "key" with a card (e.g. "daily-report-2026-12-09").
--     When a card with the same key already exists from that webhook, it is
--     updated instead of posting again (sites that report late fill in the
--     same daily report).

-- ---------------------------------------------------------------------------
-- 1. Forms
-- ---------------------------------------------------------------------------
create table if not exists public.app_forms (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  description text check (description is null or char_length(description) <= 200),
  endpoint_url text not null check (char_length(endpoint_url) <= 500 and endpoint_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$'),
  signing_secret text not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  submit_count integer not null default 0,
  revoked_at timestamptz
);
create index if not exists app_forms_conversation_idx on public.app_forms (conversation_id) where revoked_at is null;

alter table public.app_forms enable row level security;
-- No direct access: members use list_app_forms(); the secret never leaves the server.

-- ---------------------------------------------------------------------------
-- 2. Cards: an optional key so an app can update its card in place.
-- ---------------------------------------------------------------------------
alter table public.message_cards add column if not exists card_key text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_cards_card_key_format') then
    alter table public.message_cards
      add constraint message_cards_card_key_format check (card_key is null or card_key ~ '^[A-Za-z0-9._:-]{1,120}$');
  end if;
end;
$$;
create unique index if not exists message_cards_webhook_key_idx
  on public.message_cards (webhook_id, card_key) where card_key is not null;

-- Shared checks for a table card (webhooks and form replies).
create or replace function public.check_table_card(p_card jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_card ->> 'type' is distinct from 'table' then
    raise exception 'card.type must be "table"' using errcode = '22023';
  end if;
  if octet_length(p_card::text) > 262144 then
    raise exception 'The card is too large (256 KB at most)' using errcode = '22023';
  end if;
  if jsonb_typeof(p_card -> 'columns') is distinct from 'array' or jsonb_array_length(p_card -> 'columns') not between 1 and 24 then
    raise exception 'card.columns needs 1 to 24 columns' using errcode = '22023';
  end if;
  if jsonb_typeof(p_card -> 'rows') is distinct from 'array' or jsonb_array_length(p_card -> 'rows') > 1000 then
    raise exception 'card.rows needs up to 1000 rows' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Managing forms: administrators and the team's owners (same as webhooks).
-- ---------------------------------------------------------------------------
create or replace function public.create_app_form(p_conversation_id uuid, p_name text, p_description text, p_endpoint_url text)
returns table (form_id uuid, secret text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
  v_id uuid;
  v_url text := btrim(coalesce(p_endpoint_url, ''));
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only team owners and administrators can add forms to a channel' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 60 then
    raise exception 'Give the form a name (up to 60 characters)' using errcode = '22023';
  end if;
  if char_length(coalesce(p_description, '')) > 200 then
    raise exception 'Keep the description under 200 characters' using errcode = '22023';
  end if;
  if char_length(v_url) > 500 or v_url !~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$' then
    raise exception 'The form address must start with https://' using errcode = '22023';
  end if;
  if (select count(*) from public.app_forms f where f.conversation_id = p_conversation_id and f.revoked_at is null) >= 10 then
    raise exception 'A channel can have up to 10 forms' using errcode = '22023';
  end if;
  v_secret := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.app_forms (conversation_id, name, description, endpoint_url, signing_secret, created_by)
  values (p_conversation_id, btrim(p_name), nullif(btrim(coalesce(p_description, '')), ''), v_url, v_secret, auth.uid())
  returning id into v_id;
  perform public.write_audit('app_form.created', 'app_form', v_id::text,
    jsonb_build_object('conversation_id', p_conversation_id, 'name', btrim(p_name), 'endpoint_url', v_url));
  return query select v_id, v_secret;
end;
$$;

-- Members see the channel's forms (to open them); managers also see the address.
create or replace function public.list_app_forms(p_conversation_id uuid)
returns table (id uuid, name text, description text, endpoint_url text, created_at timestamptz, last_used_at timestamptz, submit_count integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_manager boolean;
begin
  if not public.can_access_conversation(p_conversation_id) then
    raise exception 'Conversation not found' using errcode = '42501';
  end if;
  v_manager := public.can_manage_webhooks(p_conversation_id);
  return query
    select f.id, f.name, f.description,
           case when v_manager then f.endpoint_url end,
           f.created_at, f.last_used_at, f.submit_count
    from public.app_forms f
    where f.conversation_id = p_conversation_id and f.revoked_at is null
    order by f.created_at;
end;
$$;

create or replace function public.revoke_app_form(p_form_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv uuid;
begin
  select conversation_id into v_conv from public.app_forms where id = p_form_id;
  if v_conv is null or not public.can_manage_webhooks(v_conv) then
    raise exception 'Form not found' using errcode = '42501';
  end if;
  update public.app_forms set revoked_at = coalesce(revoked_at, now()) where id = p_form_id;
  perform public.write_audit('app_form.revoked', 'app_form', p_form_id::text, jsonb_build_object('conversation_id', v_conv));
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Opening and submitting (service key only: called by /api/forms/<id>/*
--    after the server has checked who the member is).
-- ---------------------------------------------------------------------------
create or replace function public.app_form_target(p_form_id uuid, p_user_id uuid)
returns table (conversation_id uuid, form_name text, endpoint_url text, signing_secret text, channel_name text, team_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_form public.app_forms%rowtype;
begin
  select * into v_form from public.app_forms f where f.id = p_form_id;
  if v_form.id is null or v_form.revoked_at is not null
     or not public.user_can_access_conversation(v_form.conversation_id, p_user_id) then
    raise exception 'Form not found' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.conversations c
    join public.channels ch on ch.id = c.channel_id
    join public.teams t on t.id = ch.team_id
    where c.id = v_form.conversation_id and (ch.archived_at is not null or t.archived_at is not null)
  ) then
    raise exception 'This channel is archived' using errcode = '22023';
  end if;
  return query
    select v_form.conversation_id, v_form.name, v_form.endpoint_url, v_form.signing_secret, ch.name, t.name
    from public.conversations c
    join public.channels ch on ch.id = c.channel_id
    join public.teams t on t.id = ch.team_id
    where c.id = v_form.conversation_id;
end;
$$;

-- Posts the other app's reply as the member's own message, with its card.
-- Mentions are given as email addresses; only members of the channel are mentioned.
create or replace function public.post_app_form_submission(
  p_form_id uuid,
  p_user_id uuid,
  p_body text,
  p_card jsonb default null,
  p_mention_emails text[] default '{}'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_form public.app_forms%rowtype;
  v_msg uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_mentions uuid[];
begin
  select * into v_form from public.app_forms f where f.id = p_form_id;
  if v_form.id is null or v_form.revoked_at is not null
     or not public.user_can_access_conversation(v_form.conversation_id, p_user_id) then
    raise exception 'Form not found' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.conversations c
    join public.channels ch on ch.id = c.channel_id
    join public.teams t on t.id = ch.team_id
    where c.id = v_form.conversation_id and (ch.archived_at is not null or t.archived_at is not null)
  ) then
    raise exception 'This channel is archived' using errcode = '22023';
  end if;
  if p_card is not null then
    perform public.check_table_card(p_card);
  end if;
  if v_body = '' then
    v_body := coalesce(nullif(btrim(concat_ws(' · ', p_card ->> 'title', p_card ->> 'subtitle')), ''), 'Filled the ' || v_form.name || ' form');
  end if;

  select coalesce(array_agg(distinct u.id), '{}') into v_mentions
    from auth.users u
   where lower(u.email) in (select lower(btrim(e)) from unnest(coalesce(p_mention_emails, '{}')) as e)
     and u.id <> p_user_id
     and public.user_can_access_conversation(v_form.conversation_id, u.id);

  insert into public.messages (conversation_id, sender_id, kind, body, mentions)
  values (v_form.conversation_id, p_user_id, 'user', left(v_body, 8000), v_mentions)
  returning id into v_msg;

  if p_card is not null then
    insert into public.message_cards (message_id, conversation_id, webhook_id, source, payload)
    values (v_msg, v_form.conversation_id, null, v_form.name, p_card);
  end if;

  update public.app_forms set last_used_at = now(), submit_count = submit_count + 1 where id = v_form.id;
  return v_msg;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Incoming webhooks: an optional key updates the earlier card in place.
-- ---------------------------------------------------------------------------
drop function if exists public.post_incoming_webhook(uuid, text, text, jsonb);
create or replace function public.post_incoming_webhook(p_webhook_id uuid, p_secret text, p_body text, p_card jsonb default null, p_key text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hook public.incoming_webhooks%rowtype;
  v_msg uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_key text := nullif(btrim(coalesce(p_key, '')), '');
  v_existing uuid;
begin
  select * into v_hook from public.incoming_webhooks where id = p_webhook_id;
  if v_hook.id is null or v_hook.revoked_at is not null
     or v_hook.secret_hash <> encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') then
    raise exception 'Unknown webhook or wrong secret' using errcode = '42501';
  end if;
  -- The channel must still be open.
  if exists (
    select 1 from public.conversations c
    join public.channels ch on ch.id = c.channel_id
    join public.teams t on t.id = ch.team_id
    where c.id = v_hook.conversation_id and (ch.archived_at is not null or t.archived_at is not null)
  ) then
    raise exception 'This channel is archived' using errcode = '22023';
  end if;

  if v_key is not null then
    if p_card is null then
      raise exception 'A key is only used with a card' using errcode = '22023';
    end if;
    if v_key !~ '^[A-Za-z0-9._:-]{1,120}$' then
      raise exception 'key: use up to 120 letters, digits and . _ : -' using errcode = '22023';
    end if;
  end if;

  if p_card is not null then
    perform public.check_table_card(p_card);
    if v_body = '' then
      v_body := btrim(concat_ws(' · ', p_card ->> 'title', p_card ->> 'subtitle'));
    end if;
  end if;
  if v_body = '' then
    raise exception 'Send some text or a card' using errcode = '22023';
  end if;

  -- Same key from the same webhook: update the earlier post (unless it was deleted).
  if v_key is not null then
    select mc.message_id into v_existing
      from public.message_cards mc
      join public.messages m on m.id = mc.message_id
     where mc.webhook_id = v_hook.id and mc.card_key = v_key and m.deleted_at is null;
    if v_existing is not null then
      update public.message_cards set payload = p_card, source = v_hook.name where message_id = v_existing;
      update public.messages set body = left(v_body, 8000), edited_at = now() where id = v_existing;
      update public.incoming_webhooks set last_used_at = now(), post_count = post_count + 1 where id = v_hook.id;
      return v_existing;
    end if;
    -- A deleted post keeps no card, but clear any leftover so the key is free.
    delete from public.message_cards where webhook_id = v_hook.id and card_key = v_key;
  end if;

  insert into public.messages (conversation_id, sender_id, kind, body)
  values (v_hook.conversation_id, null, 'user', left(v_body, 8000))
  returning id into v_msg;

  if p_card is not null then
    insert into public.message_cards (message_id, conversation_id, webhook_id, source, payload, card_key)
    values (v_msg, v_hook.conversation_id, v_hook.id, v_hook.name, p_card, v_key);
  end if;

  update public.incoming_webhooks set last_used_at = now(), post_count = post_count + 1 where id = v_hook.id;
  return v_msg;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.check_table_card(jsonb) from public, anon, authenticated;
revoke execute on function public.create_app_form(uuid, text, text, text) from public, anon;
revoke execute on function public.list_app_forms(uuid) from public, anon;
revoke execute on function public.revoke_app_form(uuid) from public, anon;
revoke execute on function public.app_form_target(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.post_app_form_submission(uuid, uuid, text, jsonb, text[]) from public, anon, authenticated;
revoke execute on function public.post_incoming_webhook(uuid, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_app_form(uuid, text, text, text) to authenticated;
grant execute on function public.list_app_forms(uuid) to authenticated;
grant execute on function public.revoke_app_form(uuid) to authenticated;
grant execute on function public.check_table_card(jsonb) to service_role;
grant execute on function public.app_form_target(uuid, uuid) to service_role;
grant execute on function public.post_app_form_submission(uuid, uuid, text, jsonb, text[]) to service_role;
grant execute on function public.post_incoming_webhook(uuid, text, text, jsonb, text) to service_role;

-- Let the API see the new functions straight away.
notify pgrst, 'reload schema';
