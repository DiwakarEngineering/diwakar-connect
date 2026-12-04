-- Diwakar Connect - incoming webhooks: other company apps (e.g. Diwakar Suite)
-- post messages and table cards (like the daily Team Performance snapshot)
-- into a team channel.
-- Additive and safe to run more than once.
--
-- How it works:
--   * A team owner (or an administrator) creates a webhook on a channel and
--     gets its address and a secret, shown once. Only a hash of the secret
--     is stored.
--   * The other app POSTs to https://<connect>/api/hooks/<id> with
--     "Authorization: Bearer <secret>". The server checks the secret and
--     calls post_incoming_webhook() with the service key.
--   * The message is posted by the app (no person as sender); a table card,
--     if sent, is stored in message_cards and shown under the message.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table if not exists public.incoming_webhooks (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  secret_hash text not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  post_count integer not null default 0,
  revoked_at timestamptz
);
create index if not exists incoming_webhooks_conversation_idx on public.incoming_webhooks (conversation_id);

alter table public.incoming_webhooks enable row level security;
-- No direct access: managers use list_incoming_webhooks(); the secret hash never leaves the database.

create table if not exists public.message_cards (
  message_id uuid primary key references public.messages (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  webhook_id uuid references public.incoming_webhooks (id) on delete set null,
  source text not null default 'App' check (char_length(source) between 1 and 60),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists message_cards_conversation_idx on public.message_cards (conversation_id, created_at desc);

alter table public.message_cards enable row level security;
drop policy if exists "Members read message cards" on public.message_cards;
create policy "Members read message cards"
  on public.message_cards for select to authenticated
  using (public.can_access_conversation(conversation_id));

-- ---------------------------------------------------------------------------
-- 2. Who may manage a channel's webhooks: administrators and the team's owners.
-- ---------------------------------------------------------------------------
create or replace function public.can_manage_webhooks(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.conversations c
    join public.channels ch on ch.id = c.channel_id
    where c.id = p_conversation_id and c.kind = 'channel'
      and public.can_manage_team(ch.team_id)
  );
$$;

create or replace function public.create_incoming_webhook(p_conversation_id uuid, p_name text)
returns table (webhook_id uuid, secret text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
  v_id uuid;
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only team owners and administrators can add webhooks to a channel' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 60 then
    raise exception 'Give the webhook a name (up to 60 characters)' using errcode = '22023';
  end if;
  if (select count(*) from public.incoming_webhooks w where w.conversation_id = p_conversation_id and w.revoked_at is null) >= 10 then
    raise exception 'A channel can have up to 10 webhooks' using errcode = '22023';
  end if;
  -- 244 random bits (gen_random_uuid uses the strong random source).
  v_secret := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.incoming_webhooks (conversation_id, name, secret_hash, created_by)
  values (p_conversation_id, btrim(p_name), encode(sha256(convert_to(v_secret, 'UTF8')), 'hex'), auth.uid())
  returning id into v_id;
  perform public.write_audit('webhook.created', 'incoming_webhook', v_id::text, jsonb_build_object('conversation_id', p_conversation_id, 'name', btrim(p_name)));
  return query select v_id, v_secret;
end;
$$;

create or replace function public.list_incoming_webhooks(p_conversation_id uuid)
returns table (id uuid, name text, created_by uuid, created_at timestamptz, last_used_at timestamptz, post_count integer, revoked_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_webhooks(p_conversation_id) then
    raise exception 'Only team owners and administrators can see a channel''s webhooks' using errcode = '42501';
  end if;
  return query
    select w.id, w.name, w.created_by, w.created_at, w.last_used_at, w.post_count, w.revoked_at
    from public.incoming_webhooks w
    where w.conversation_id = p_conversation_id
    order by w.revoked_at nulls first, w.created_at desc;
end;
$$;

create or replace function public.revoke_incoming_webhook(p_webhook_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv uuid;
begin
  select conversation_id into v_conv from public.incoming_webhooks where id = p_webhook_id;
  if v_conv is null or not public.can_manage_webhooks(v_conv) then
    raise exception 'Webhook not found' using errcode = '42501';
  end if;
  update public.incoming_webhooks set revoked_at = coalesce(revoked_at, now()) where id = p_webhook_id;
  perform public.write_audit('webhook.revoked', 'incoming_webhook', p_webhook_id::text, jsonb_build_object('conversation_id', v_conv));
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Posting (service key only: called by /api/hooks/<id>).
--    The secret is checked here, so a wrong secret can never post.
-- ---------------------------------------------------------------------------
create or replace function public.post_incoming_webhook(p_webhook_id uuid, p_secret text, p_body text, p_card jsonb default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hook public.incoming_webhooks%rowtype;
  v_msg uuid;
  v_body text := btrim(coalesce(p_body, ''));
  v_kind text;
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

  if p_card is not null then
    v_kind := p_card ->> 'type';
    if v_kind is distinct from 'table' then
      raise exception 'card.type must be "table"' using errcode = '22023';
    end if;
    if octet_length(p_card::text) > 262144 then
      raise exception 'The card is too large (256 KB at most)' using errcode = '22023';
    end if;
    if jsonb_typeof(p_card -> 'columns') <> 'array' or jsonb_array_length(p_card -> 'columns') not between 1 and 24 then
      raise exception 'card.columns needs 1 to 24 columns' using errcode = '22023';
    end if;
    if jsonb_typeof(p_card -> 'rows') <> 'array' or jsonb_array_length(p_card -> 'rows') > 1000 then
      raise exception 'card.rows needs up to 1000 rows' using errcode = '22023';
    end if;
    if v_body = '' then
      v_body := btrim(concat_ws(' · ', p_card ->> 'title', p_card ->> 'subtitle'));
    end if;
  end if;
  if v_body = '' then
    raise exception 'Send some text or a card' using errcode = '22023';
  end if;

  insert into public.messages (conversation_id, sender_id, kind, body)
  values (v_hook.conversation_id, null, 'user', left(v_body, 8000))
  returning id into v_msg;

  if p_card is not null then
    insert into public.message_cards (message_id, conversation_id, webhook_id, source, payload)
    values (v_msg, v_hook.conversation_id, v_hook.id, v_hook.name, p_card);
  end if;

  update public.incoming_webhooks set last_used_at = now(), post_count = post_count + 1 where id = v_hook.id;
  return v_msg;
end;
$$;

revoke execute on function public.can_manage_webhooks(uuid) from public, anon;
revoke execute on function public.create_incoming_webhook(uuid, text) from public, anon;
revoke execute on function public.list_incoming_webhooks(uuid) from public, anon;
revoke execute on function public.revoke_incoming_webhook(uuid) from public, anon;
revoke execute on function public.post_incoming_webhook(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.can_manage_webhooks(uuid) to authenticated;
grant execute on function public.create_incoming_webhook(uuid, text) to authenticated;
grant execute on function public.list_incoming_webhooks(uuid) to authenticated;
grant execute on function public.revoke_incoming_webhook(uuid) to authenticated;
grant execute on function public.post_incoming_webhook(uuid, text, text, jsonb) to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'message_cards') then
      alter publication supabase_realtime add table public.message_cards;
    end if;
  end if;
end;
$$;
