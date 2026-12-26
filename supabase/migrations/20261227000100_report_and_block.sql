-- Diwakar Connect - report messages and people, and block someone.
--
-- Google Play and the App Store ask this of every app with chat, also company-only ones.
-- * Report: anyone can report a message they can see, or a colleague. Administrators get a
--   notification and handle it on the website (Admin > Reports). The text is copied into the
--   report, so deleting the message afterwards doesn't hide it.
-- * Block: neither side can write or call in their one-to-one chat until it is undone, and the
--   blocked person's mentions and replies elsewhere no longer notify. Group chats and channels
--   stay as they are, because work happens there.
-- Additive and safe to run more than once.

create table if not exists public.user_blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index if not exists user_blocks_blocked_idx on public.user_blocks (blocked_id);

create table if not exists public.content_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references public.profiles (id) on delete set null,
  reported_user_id uuid references public.profiles (id) on delete set null,
  message_id uuid references public.messages (id) on delete set null,
  conversation_id uuid references public.conversations (id) on delete set null,
  reason text not null check (reason in ('harassment', 'inappropriate', 'spam', 'other')),
  details text check (details is null or char_length(details) <= 1000),
  -- The message as it was when reported.
  message_text text,
  message_files integer not null default 0,
  message_at timestamptz,
  status text not null default 'open' check (status in ('open', 'action_taken', 'dismissed')),
  handled_by uuid references public.profiles (id) on delete set null,
  handled_at timestamptz,
  handled_note text check (handled_note is null or char_length(handled_note) <= 500),
  created_at timestamptz not null default now()
);
create index if not exists content_reports_status_idx on public.content_reports (status, created_at desc);
create index if not exists content_reports_reporter_idx on public.content_reports (reporter_id);

-- Read and changed only through the functions below.
alter table public.user_blocks enable row level security;
alter table public.content_reports enable row level security;
revoke all on table public.user_blocks, public.content_reports from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Blocking
-- ---------------------------------------------------------------------------
-- The one rule behind writing, calling, files, polls and approvals. New: not in a
-- one-to-one chat where either side has blocked the other.
create or replace function public.can_post_to_conversation(p_conversation uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.can_access_conversation(p_conversation)
    and not exists (
      select 1
      from public.conversations c
      join public.channels ch on ch.id = c.channel_id
      join public.teams t on t.id = ch.team_id
      where c.id = p_conversation
        and (ch.archived_at is not null or t.archived_at is not null)
    )
    and not exists (
      select 1
      from public.conversations c
      join public.conversation_members a on a.conversation_id = c.id
      join public.conversation_members b on b.conversation_id = c.id
      join public.user_blocks ub on ub.blocker_id = a.user_id and ub.blocked_id = b.user_id
      where c.id = p_conversation and c.kind = 'direct'
    );
$$;

create or replace function public.block_user(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_active_member() then
    raise exception 'Your account is not active' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You can''t block yourself' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'That person no longer exists' using errcode = '22023';
  end if;
  insert into public.user_blocks (blocker_id, blocked_id) values (auth.uid(), p_user_id) on conflict do nothing;
end;
$$;

create or replace function public.unblock_user(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.user_blocks b where b.blocker_id = auth.uid() and b.blocked_id = p_user_id;
$$;

-- Only the people I blocked. Nobody is told that they were blocked.
create or replace function public.list_blocked_users()
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(b.blocked_id order by b.created_at), '{}') from public.user_blocks b where b.blocker_id = auth.uid();
$$;

create or replace function public.skip_blocked_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.user_blocks b where b.blocker_id = new.user_id and b.blocked_id = new.actor_id) then
    return null;
  end if;
  return new;
end;
$$;
drop trigger if exists notifications_skip_blocked on public.notifications;
create trigger notifications_skip_blocked
  before insert on public.notifications
  for each row when (new.actor_id is not null and new.kind in ('mention', 'reply'))
  execute function public.skip_blocked_notification();

-- ---------------------------------------------------------------------------
-- 2. Reporting
-- ---------------------------------------------------------------------------
create or replace function public.report_content(p_reason text, p_message_id uuid default null, p_user_id uuid default null, p_details text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.messages%rowtype;
  v_person uuid := p_user_id;
  v_details text := nullif(left(btrim(coalesce(p_details, '')), 1000), '');
begin
  if not public.is_active_member() then
    raise exception 'Your account is not active' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('harassment', 'inappropriate', 'spam', 'other') then
    raise exception 'Choose a reason' using errcode = '22023';
  end if;
  if p_message_id is not null then
    select * into m from public.messages x where x.id = p_message_id;
    if m.id is null or m.kind <> 'user' or not public.can_access_conversation(m.conversation_id) then
      raise exception 'That message isn''t available' using errcode = '22023';
    end if;
    if m.deleted_at is not null then
      raise exception 'That message was already deleted' using errcode = '22023';
    end if;
    v_person := m.sender_id;
  elsif v_person is null or not exists (select 1 from public.profiles p where p.id = v_person) then
    raise exception 'Choose a message or a person to report' using errcode = '22023';
  end if;
  if v_person = auth.uid() then
    raise exception 'You can''t report yourself' using errcode = '22023';
  end if;
  -- Reported twice: the open report is enough.
  if exists (
    select 1 from public.content_reports r
    where r.reporter_id = auth.uid() and r.status = 'open'
      and r.message_id is not distinct from p_message_id and r.reported_user_id is not distinct from v_person
  ) then
    return;
  end if;
  if (select count(*) from public.content_reports r where r.reporter_id = auth.uid() and r.created_at > now() - interval '1 day') >= 30 then
    raise exception 'You have sent many reports today. Please contact an administrator.' using errcode = '22023';
  end if;

  insert into public.content_reports (reporter_id, reported_user_id, message_id, conversation_id, reason, details, message_text, message_files, message_at)
  values (auth.uid(), v_person, m.id, m.conversation_id, p_reason, v_details,
          case when m.id is not null then coalesce(nullif(m.body, ''), case when m.sticker is not null then '[Sticker]' else '' end) end,
          (select count(*) from public.attachments a where a.message_id = p_message_id), m.created_at);

  -- Administrators other than the person reported.
  insert into public.notifications (user_id, kind, title, body)
  select p.id, 'system', 'New report to review', 'Open Admin, then Reports, on the website.'
  from public.user_roles ur join public.profiles p on p.id = ur.user_id
  where ur.role in ('owner', 'admin') and p.employment_status = 'active' and p.id is distinct from v_person and p.id <> auth.uid();
end;
$$;

-- For administrators. Nobody sees a report about themselves.
create or replace function public.list_reports(p_open_only boolean default true)
returns table (
  id uuid, reason text, details text, created_at timestamptz, reporter_name text, reported_user_id uuid, reported_name text,
  message_id uuid, message_text text, message_files integer, message_at timestamptz, message_deleted boolean, place text,
  status text, handled_by_name text, handled_at timestamptz, handled_note text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only administrators can see reports' using errcode = '42501';
  end if;
  return query
    select r.id, r.reason, r.details, r.created_at, rp.display_name, r.reported_user_id, tp.display_name,
           r.message_id, r.message_text, r.message_files, r.message_at, m.deleted_at is not null,
           case when r.conversation_id is not null then btrim(public.conversation_label(r.conversation_id)) end,
           r.status, hp.display_name, r.handled_at, r.handled_note
    from public.content_reports r
    left join public.profiles rp on rp.id = r.reporter_id
    left join public.profiles tp on tp.id = r.reported_user_id
    left join public.profiles hp on hp.id = r.handled_by
    left join public.messages m on m.id = r.message_id
    where r.reported_user_id is distinct from auth.uid() and (not p_open_only or r.status = 'open')
    order by (r.status = 'open') desc, r.created_at desc
    limit 200;
end;
$$;

create or replace function public.resolve_report(p_report_id uuid, p_status text, p_note text default null, p_remove_message boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.content_reports%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Only administrators can handle reports' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('action_taken', 'dismissed') then
    raise exception 'Choose what was done' using errcode = '22023';
  end if;
  select * into r from public.content_reports x where x.id = p_report_id for update;
  if r.id is null or r.reported_user_id is not distinct from auth.uid() then
    raise exception 'That report isn''t available' using errcode = '22023';
  end if;
  if r.status <> 'open' then
    raise exception 'Someone has already handled this report' using errcode = '22023';
  end if;
  if p_remove_message and r.message_id is not null then
    update public.messages set deleted_at = now(), deleted_by = auth.uid(), body = '', mentions = '{}', sticker = null, pinned_at = null, pinned_by = null
    where id = r.message_id and deleted_at is null;
  end if;
  update public.content_reports set status = p_status, handled_by = auth.uid(), handled_at = now(), handled_note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
  where id = r.id;
  perform public.write_audit('report.handled', 'user', r.reported_user_id::text,
    jsonb_build_object('result', p_status, 'reason', r.reason, 'message_removed', p_remove_message and r.message_id is not null));
  if r.reporter_id is not null and r.reporter_id <> auth.uid() then
    insert into public.notifications (user_id, kind, title, body)
    values (r.reporter_id, 'system', 'Your report was reviewed', case p_status when 'action_taken' then 'An administrator took action. Thank you for telling us.' else 'An administrator looked at it and no action was needed.' end);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Who may call what
-- ---------------------------------------------------------------------------
revoke execute on function public.skip_blocked_notification() from public, anon, authenticated;
revoke execute on function public.block_user(uuid) from public, anon;
revoke execute on function public.unblock_user(uuid) from public, anon;
revoke execute on function public.list_blocked_users() from public, anon;
revoke execute on function public.report_content(text, uuid, uuid, text) from public, anon;
revoke execute on function public.list_reports(boolean) from public, anon;
revoke execute on function public.resolve_report(uuid, text, text, boolean) from public, anon;
grant execute on function public.block_user(uuid) to authenticated;
grant execute on function public.unblock_user(uuid) to authenticated;
grant execute on function public.list_blocked_users() to authenticated;
grant execute on function public.report_content(text, uuid, uuid, text) to authenticated;
grant execute on function public.list_reports(boolean) to authenticated;
grant execute on function public.resolve_report(uuid, text, text, boolean) to authenticated;
