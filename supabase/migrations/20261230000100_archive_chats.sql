-- Diwakar Connect - archive a chat, a channel or all channels of a team, in my own lists only.
-- Archived chats stay archived when new messages arrive (Hide brings them back); notifications
-- and unread counts are as before. Not the same as teams.archived_at / channels.archived_at,
-- which make a team or channel read-only for everyone.
-- Additive and safe to run more than once.

alter table public.conversation_user_state add column if not exists archived_at timestamptz;

create or replace function public.archive_conversations(p_conversation_ids uuid[], p_archived boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_archived is null or coalesce(cardinality(p_conversation_ids), 0) not between 1 and 500 then
    raise exception 'Choose what to archive' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_conversation_ids) i where i is null or not coalesce(public.can_access_conversation(i), false)) then
    raise exception 'Conversation not found' using errcode = '42501';
  end if;
  insert into public.conversation_user_state as s (conversation_id, user_id, archived_at)
  select distinct i, auth.uid(), case when p_archived then now() end from unnest(p_conversation_ids) i
  on conflict (conversation_id, user_id) do update set archived_at = excluded.archived_at;
end;
$$;
revoke execute on function public.archive_conversations(uuid[], boolean) from public, anon;
grant execute on function public.archive_conversations(uuid[], boolean) to authenticated;

-- As before, and whether I archived it.
drop function if exists public.list_my_conversations(boolean, text, integer);
create function public.list_my_conversations(
  p_unread_only boolean default false,
  p_search text default null,
  p_limit integer default 100
)
returns table (
  conversation_id uuid,
  kind public.conversation_kind,
  title text,
  other_user_id uuid,
  member_count integer,
  last_message_at timestamptz,
  last_message_preview text,
  last_message_kind public.message_kind,
  last_sender_id uuid,
  unread_count integer,
  is_pinned boolean,
  is_muted boolean,
  is_favorite boolean,
  team_id uuid,
  team_name text,
  channel_id uuid,
  is_marked_unread boolean,
  is_archived boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    -- Direct and group chats I am in.
    select c.id, cm.joined_at as since
    from public.conversations c
    join public.conversation_members cm
      on cm.conversation_id = c.id and cm.user_id = auth.uid() and cm.left_at is null
    where c.kind in ('direct', 'group')
    union all
    -- Channels of teams I belong to (private channels only if I am a member).
    select c.id, tm.created_at as since
    from public.conversations c
    join public.channels ch on ch.id = c.channel_id and ch.archived_at is null
    join public.teams t on t.id = ch.team_id and t.archived_at is null
    join public.team_members tm on tm.team_id = t.id and tm.user_id = auth.uid()
    where c.kind = 'channel'
      and public.user_can_access_channel(ch.id, auth.uid())
  ),
  convs as (
    select
      c.id as conversation_id,
      c.kind,
      case
        when c.kind = 'channel' then ch.name
        when c.kind = 'group' then coalesce(c.title, names.list, 'Group chat')
        when other.id = auth.uid() then other.display_name || ' (you)'
        else coalesce(other.display_name, 'Former employee')
      end as title,
      case when c.kind = 'direct' then other.id end as other_user_id,
      mc.n::integer as member_count,
      coalesce(c.last_message_at, c.created_at) as last_message_at,
      case
        when lm.id is null then null
        when lm.deleted_at is not null then 'Message deleted'
        when lm.sticker is not null and lm.body = '' then 'Sent a sticker'
        when lm.body = '' then 'Sent an attachment'
        else left(lm.body, 140)
      end as last_message_preview,
      lm.kind as last_message_kind,
      lm.sender_id as last_sender_id,
      greatest(coalesce(unread.n, 0), case when coalesce(s.marked_unread, false) then 1 else 0 end)::integer as unread_count,
      coalesce(s.is_pinned, false) as is_pinned,
      coalesce(s.is_muted, false) as is_muted,
      coalesce(s.is_favorite, false) as is_favorite,
      t.id as team_id,
      t.name as team_name,
      ch.id as channel_id,
      coalesce(s.marked_unread, false) as is_marked_unread,
      s.hidden_at,
      s.archived_at is not null as is_archived
    from mine
    join public.conversations c on c.id = mine.id
    left join public.channels ch on ch.id = c.channel_id
    left join public.teams t on t.id = ch.team_id
    left join public.conversation_user_state s
      on s.conversation_id = c.id and s.user_id = auth.uid()
    left join lateral (
      select p.id, p.display_name
      from public.conversation_members m2
      join public.profiles p on p.id = m2.user_id
      where m2.conversation_id = c.id
      order by (m2.user_id = auth.uid()), p.display_name
      limit 1
    ) other on c.kind = 'direct'
    left join lateral (
      select string_agg(x.display_name, ', ' order by x.display_name) as list
      from (
        select p.display_name
        from public.conversation_members m2
        join public.profiles p on p.id = m2.user_id
        where m2.conversation_id = c.id and m2.left_at is null and m2.user_id <> auth.uid()
        order by p.display_name
        limit 3
      ) x
    ) names on c.kind = 'group'
    left join lateral (
      select case
        when c.kind = 'channel' then (
          select count(*) from public.team_members tm2 where tm2.team_id = ch.team_id
        )
        else (
          select count(*) from public.conversation_members m3
          where m3.conversation_id = c.id and m3.left_at is null
        )
      end as n
    ) mc on true
    left join lateral (
      select m.id, m.body, m.kind, m.sender_id, m.deleted_at, m.sticker
      from public.messages m
      where m.conversation_id = c.id
        and (s.cleared_at is null or m.created_at > s.cleared_at)
      order by m.created_at desc, m.id desc
      limit 1
    ) lm on true
    left join lateral (
      -- Counted up to 100 only: badges show "99+" above 99, and an unbounded
      -- count over a busy channel's history was the slowest part of this list.
      select count(*) as n from (
        select 1 from public.messages m
        where m.conversation_id = c.id
          and m.kind = 'user'
          and m.deleted_at is null
          and m.sender_id is distinct from auth.uid()
          and m.created_at > coalesce(s.last_read_at, mine.since)
        limit 100
      ) x
    ) unread on true
    where public.is_active_member()
  )
  select
    r.conversation_id, r.kind, r.title, r.other_user_id, r.member_count, r.last_message_at,
    r.last_message_preview, r.last_message_kind, r.last_sender_id, r.unread_count, r.is_pinned,
    r.is_muted, r.is_favorite, r.team_id, r.team_name, r.channel_id, r.is_marked_unread, r.is_archived
  from convs r
  where (not coalesce(p_unread_only, false) or r.unread_count > 0)
    and (
      p_search is null or btrim(p_search) = ''
      or position(lower(btrim(p_search)) in lower(r.title)) > 0
      or position(lower(btrim(p_search)) in lower(coalesce(r.team_name, ''))) > 0
    )
    -- Hidden until something newer than the moment it was hidden (search still finds it).
    and (
      r.hidden_at is null
      or r.last_message_at > r.hidden_at
      or (p_search is not null and btrim(p_search) <> '')
    )
  order by r.is_pinned desc, r.last_message_at desc
  limit least(greatest(coalesce(p_limit, 100), 1), 300);
$$;

revoke execute on function public.list_my_conversations(boolean, text, integer) from public, anon;
grant execute on function public.list_my_conversations(boolean, text, integer) to authenticated;

create or replace function public.get_conversation_overview(p_conversation uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'conversation', to_jsonb(c) - 'search',
    'can_post', public.can_post_to_conversation(c.id),
    'user_state', (
      select jsonb_build_object(
        'is_pinned', s.is_pinned,
        'is_muted', s.is_muted,
        'is_favorite', s.is_favorite,
        'cleared_at', s.cleared_at
      )
      from public.conversation_user_state s
      where s.conversation_id = c.id and s.user_id = (select auth.uid())
    ),
    'is_archived', exists (
      select 1 from public.conversation_user_state s
      where s.conversation_id = c.id and s.user_id = (select auth.uid()) and s.archived_at is not null
    ),
    'channel', to_jsonb(ch),
    'team', case when t.id is not null
      then jsonb_build_object('id', t.id, 'name', t.name, 'archived_at', t.archived_at) end,
    'can_manage_team', case when ch.id is not null then public.can_manage_team(ch.team_id) else false end,
    'members', case
      when c.kind = 'channel' and ch.visibility = 'private' then coalesce((
        select jsonb_agg(jsonb_build_object('user_id', cm.user_id, 'role', null, 'left_at', null))
        from public.channel_members cm where cm.channel_id = ch.id
      ), '[]'::jsonb)
      when c.kind = 'channel' then coalesce((
        select jsonb_agg(jsonb_build_object('user_id', tm.user_id, 'role', null, 'left_at', null))
        from public.team_members tm where tm.team_id = ch.team_id
      ), '[]'::jsonb)
      else coalesce((
        select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role, 'left_at', m.left_at))
        from public.conversation_members m where m.conversation_id = c.id
      ), '[]'::jsonb)
    end
  )
  from public.conversations c
  left join public.channels ch on ch.id = c.channel_id
  left join public.teams t on t.id = ch.team_id
  where c.id = p_conversation;
$$;

notify pgrst, 'reload schema';
