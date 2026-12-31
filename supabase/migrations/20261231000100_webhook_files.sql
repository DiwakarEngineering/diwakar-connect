-- Diwakar Connect - an incoming webhook can post a file (a report PDF, a picture, an Excel sheet).
-- Used for the reports that arrive in the O&M team's Google Drive folder.
-- Additive and safe to run more than once.

-- One line per file sent with a key (the Drive file's id): the same file is never posted twice,
-- also when its post was deleted in Connect.
create table if not exists public.webhook_files (
  webhook_id uuid not null references public.incoming_webhooks (id) on delete cascade,
  file_key text not null check (char_length(file_key) between 1 and 120),
  message_id uuid references public.messages (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (webhook_id, file_key)
);
alter table public.webhook_files enable row level security;
revoke all on table public.webhook_files from public, anon, authenticated;

-- As before, and files sent by an app (no person) are kept under <conversation>/app/.
create or replace function public.before_attachment_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_message public.messages%rowtype;
  v_max_mb integer;
begin
  select * into v_message from public.messages m where m.id = new.message_id;
  if v_message.id is null or v_message.conversation_id <> new.conversation_id then
    raise exception 'Attachment must belong to a message in the same conversation' using errcode = '23514';
  end if;
  if not public.is_privileged_session() then
    if v_message.sender_id is distinct from auth.uid() then
      raise exception 'You can only attach files to your own messages' using errcode = '42501';
    end if;
    if v_message.deleted_at is not null or v_message.created_at < now() - interval '15 minutes' then
      raise exception 'Files can only be attached while sending a message' using errcode = '42501';
    end if;
    new.uploader_id := auth.uid();
  end if;

  select s.max_attachment_mb into v_max_mb from public.organization_settings s where s.id;
  if new.size_bytes > coalesce(v_max_mb, 25)::bigint * 1024 * 1024 then
    raise exception 'Files must be smaller than % MB', coalesce(v_max_mb, 25) using errcode = '23514';
  end if;
  if new.object_path not like new.conversation_id::text || '/' || coalesce(new.uploader_id::text, 'app') || '/%' then
    raise exception 'Attachment path does not match the conversation' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Where the webhook's file goes, and whether it was posted already. Checks the secret.
create or replace function public.webhook_file_target(p_webhook_id uuid, p_secret text, p_key text)
returns table (conversation_id uuid, already_posted boolean, message_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_hook public.incoming_webhooks%rowtype;
begin
  select * into v_hook from public.incoming_webhooks w where w.id = p_webhook_id;
  if v_hook.id is null or v_hook.revoked_at is not null
     or v_hook.secret_hash <> encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') then
    raise exception 'Unknown webhook or wrong secret' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.conversations c
    join public.channels ch on ch.id = c.channel_id
    join public.teams t on t.id = ch.team_id
    where c.id = v_hook.conversation_id and (ch.archived_at is not null or t.archived_at is not null)
  ) then
    raise exception 'This channel is archived' using errcode = '22023';
  end if;
  return query
    select v_hook.conversation_id, f.webhook_id is not null, f.message_id
      from (select 1) one
      left join public.webhook_files f on f.webhook_id = v_hook.id and f.file_key = p_key;
end;
$$;

-- The message with its file, once the file is stored. Returns the earlier post for a key already used.
create or replace function public.post_webhook_file(
  p_webhook_id uuid, p_secret text, p_key text, p_body text,
  p_object_path text, p_file_name text, p_mime_type text, p_size_bytes bigint
)
returns table (message_id uuid, posted boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conversation uuid;
  v_msg uuid := gen_random_uuid();
begin
  select t.conversation_id into v_conversation from public.webhook_file_target(p_webhook_id, p_secret, p_key) t;

  insert into public.webhook_files as f (webhook_id, file_key) values (p_webhook_id, p_key) on conflict do nothing;
  if not found then
    return query select f.message_id, false from public.webhook_files f where f.webhook_id = p_webhook_id and f.file_key = p_key;
    return;
  end if;

  insert into public.messages (id, conversation_id, sender_id, kind, body)
  values (v_msg, v_conversation, null, 'user', left(coalesce(nullif(btrim(p_body), ''), p_file_name), 4000));
  insert into public.attachments (message_id, conversation_id, uploader_id, object_path, file_name, mime_type, size_bytes)
  values (v_msg, v_conversation, null, p_object_path, p_file_name, p_mime_type, p_size_bytes);
  update public.webhook_files f set message_id = v_msg where f.webhook_id = p_webhook_id and f.file_key = p_key;
  update public.incoming_webhooks w set last_used_at = now(), post_count = w.post_count + 1 where w.id = p_webhook_id;
  return query select v_msg, true;
end;
$$;

revoke execute on function public.webhook_file_target(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.post_webhook_file(uuid, text, text, text, text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.webhook_file_target(uuid, text, text) to service_role;
grant execute on function public.post_webhook_file(uuid, text, text, text, text, text, text, bigint) to service_role;

notify pgrst, 'reload schema';
