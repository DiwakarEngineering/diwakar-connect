-- Channel forms: fix a mistake in Connect.
--
-- Each form entry posted in a channel keeps the answers that were sent, so the
-- entry can be opened again from its post ("Edit entry"), corrected and sent
-- again. The other app (Diwakar Suite) replaces its saved entry; the post and
-- its card are updated in place and marked as edited. Connect keeps who
-- changed what and when.
--
-- Who may edit an entry: the person who filled it, the team's owners and
-- organization owners/admins, while the form is still in use and the channel
-- is open. The answers are visible only to those people.

-- ---------------------------------------------------------------------------
-- 1. Entries and their history
-- ---------------------------------------------------------------------------
create table if not exists public.app_form_entries (
  message_id uuid primary key references public.messages (id) on delete cascade,
  form_id uuid not null references public.app_forms (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  submitted_by uuid references public.profiles (id) on delete set null,
  answers jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object' and octet_length(answers::text) <= 65536),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null,
  edit_count integer not null default 0
);
create index if not exists app_form_entries_conversation_idx on public.app_form_entries (conversation_id, created_at desc);

create table if not exists public.app_form_entry_changes (
  id bigint generated always as identity primary key,
  message_id uuid not null references public.messages (id) on delete cascade,
  changed_by uuid references public.profiles (id) on delete set null,
  changed_at timestamptz not null default now(),
  previous_answers jsonb not null,
  new_answers jsonb not null
);
create index if not exists app_form_entry_changes_message_idx on public.app_form_entry_changes (message_id, changed_at desc);

-- No direct access: members use the functions below.
alter table public.app_form_entries enable row level security;
alter table public.app_form_entry_changes enable row level security;
revoke all on table public.app_form_entries, public.app_form_entry_changes from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Who may edit an entry
-- ---------------------------------------------------------------------------
create or replace function public.user_can_edit_app_form_entry(p_message_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.app_form_entries e
      join public.messages m on m.id = e.message_id
      join public.app_forms f on f.id = e.form_id
      join public.conversations c on c.id = e.conversation_id
      join public.channels ch on ch.id = c.channel_id
      join public.teams t on t.id = ch.team_id
     where e.message_id = p_message_id
       and m.deleted_at is null
       and f.revoked_at is null
       and ch.archived_at is null and t.archived_at is null
       and public.user_can_access_conversation(e.conversation_id, p_user_id)
       and (
         e.submitted_by = p_user_id
         or exists (select 1 from public.user_roles r where r.user_id = p_user_id and r.role in ('owner', 'admin'))
         or exists (select 1 from public.team_members tm where tm.team_id = t.id and tm.user_id = p_user_id and tm.role = 'owner')
       )
  );
$$;

-- ---------------------------------------------------------------------------
-- 3. For members: which posts in a channel are editable entries, and one entry's answers
-- ---------------------------------------------------------------------------
create or replace function public.list_app_form_entries(p_conversation_id uuid)
returns table (message_id uuid, form_id uuid, edit_count integer, updated_at timestamptz, updated_by uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_access_conversation(p_conversation_id) then
    raise exception 'Conversation not found' using errcode = '42501';
  end if;
  return query
    select e.message_id, e.form_id, e.edit_count, e.updated_at, e.updated_by
      from public.app_form_entries e
     where e.conversation_id = p_conversation_id
       and public.user_can_edit_app_form_entry(e.message_id, auth.uid());
end;
$$;

create or replace function public.get_app_form_entry(p_message_id uuid)
returns table (message_id uuid, form_id uuid, answers jsonb, submitted_by uuid, edit_count integer, updated_at timestamptz, updated_by uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.user_can_edit_app_form_entry(p_message_id, auth.uid()) then
    raise exception 'Entry not found, or you can''t change it' using errcode = '42501';
  end if;
  return query
    select e.message_id, e.form_id, e.answers, e.submitted_by, e.edit_count, e.updated_at, e.updated_by
      from public.app_form_entries e where e.message_id = p_message_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Posting keeps the answers (same as before, plus p_answers)
-- ---------------------------------------------------------------------------
drop function if exists public.post_app_form_submission(uuid, uuid, text, jsonb, text[]);
create or replace function public.post_app_form_submission(
  p_form_id uuid,
  p_user_id uuid,
  p_body text,
  p_card jsonb default null,
  p_mention_emails text[] default '{}',
  p_answers jsonb default null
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

  insert into public.app_form_entries (message_id, form_id, conversation_id, submitted_by, answers, updated_by)
  values (v_msg, v_form.id, v_form.conversation_id, p_user_id, coalesce(p_answers, '{}'::jsonb), p_user_id);

  update public.app_forms set last_used_at = now(), submit_count = submit_count + 1 where id = v_form.id;
  return v_msg;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. A corrected entry: update the post and its card in place, keep the change
-- ---------------------------------------------------------------------------
create or replace function public.update_app_form_submission(
  p_message_id uuid,
  p_user_id uuid,
  p_body text,
  p_card jsonb default null,
  p_mention_emails text[] default '{}',
  p_answers jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry public.app_form_entries%rowtype;
  v_form public.app_forms%rowtype;
  v_body text := btrim(coalesce(p_body, ''));
  v_mentions uuid[];
  v_new_mentions uuid[];
  v_name text;
begin
  if not public.user_can_edit_app_form_entry(p_message_id, p_user_id) then
    raise exception 'Entry not found, or you can''t change it' using errcode = '42501';
  end if;
  select * into v_entry from public.app_form_entries where message_id = p_message_id for update;
  select * into v_form from public.app_forms where id = v_entry.form_id;
  if p_card is not null then
    perform public.check_table_card(p_card);
  end if;
  if v_body = '' then
    v_body := coalesce(nullif(btrim(concat_ws(' · ', p_card ->> 'title', p_card ->> 'subtitle')), ''), 'Filled the ' || v_form.name || ' form');
  end if;

  -- @mentions as the app asked; the person who filled it isn't mentioned in their own post.
  select coalesce(array_agg(distinct u.id), '{}') into v_mentions
    from auth.users u
   where lower(u.email) in (select lower(btrim(e)) from unnest(coalesce(p_mention_emails, '{}')) as e)
     and u.id is distinct from v_entry.submitted_by
     and public.user_can_access_conversation(v_entry.conversation_id, u.id);

  select coalesce(array_agg(x), '{}') into v_new_mentions
    from unnest(v_mentions) as x
   where not x = any (coalesce((select m.mentions from public.messages m where m.id = p_message_id), '{}'));

  update public.messages
     set body = left(v_body, 8000), mentions = v_mentions, edited_at = now()
   where id = p_message_id;

  if p_card is not null then
    insert into public.message_cards (message_id, conversation_id, webhook_id, source, payload)
    values (p_message_id, v_entry.conversation_id, null, v_form.name, p_card)
    on conflict (message_id) do update set payload = excluded.payload, source = excluded.source;
  else
    delete from public.message_cards where message_id = p_message_id;
  end if;

  insert into public.app_form_entry_changes (message_id, changed_by, previous_answers, new_answers)
  values (p_message_id, p_user_id, v_entry.answers, coalesce(p_answers, v_entry.answers));

  update public.app_form_entries
     set answers = coalesce(p_answers, answers), updated_at = now(), updated_by = p_user_id, edit_count = edit_count + 1
   where message_id = p_message_id;

  -- People newly mentioned by the correction (e.g. an inverter now needs checking) are told.
  if cardinality(v_new_mentions) > 0 then
    select p.display_name into v_name from public.profiles p where p.id = p_user_id;
    insert into public.notifications (user_id, kind, actor_id, conversation_id, message_id, title, body)
    select x, 'mention', p_user_id, v_entry.conversation_id, p_message_id,
           left(coalesce(v_name, 'Someone') || ' mentioned you' || coalesce(public.conversation_label(v_entry.conversation_id), ''), 200),
           nullif(left(v_body, 280), '')
      from unnest(v_new_mentions) as x
      join public.notification_preferences np on np.user_id = x and np.mentions;
  end if;

  update public.app_forms set last_used_at = now() where id = v_form.id;
  return p_message_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.user_can_edit_app_form_entry(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.list_app_form_entries(uuid) from public, anon;
revoke execute on function public.get_app_form_entry(uuid) from public, anon;
revoke execute on function public.post_app_form_submission(uuid, uuid, text, jsonb, text[], jsonb) from public, anon, authenticated;
revoke execute on function public.update_app_form_submission(uuid, uuid, text, jsonb, text[], jsonb) from public, anon, authenticated;
grant execute on function public.user_can_edit_app_form_entry(uuid, uuid) to service_role;
grant execute on function public.list_app_form_entries(uuid) to authenticated;
grant execute on function public.get_app_form_entry(uuid) to authenticated;
grant execute on function public.post_app_form_submission(uuid, uuid, text, jsonb, text[], jsonb) to service_role;
grant execute on function public.update_app_form_submission(uuid, uuid, text, jsonb, text[], jsonb) to service_role;

notify pgrst, 'reload schema';
