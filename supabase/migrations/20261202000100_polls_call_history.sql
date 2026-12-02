-- Diwakar Connect - polls in chats and channels, deleting call history, hiding channels.
-- Additive and safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. Hide: team channels can be hidden from my Teams list too (not a team's main channel).
-- ---------------------------------------------------------------------------
create or replace function public.hide_conversation(p_conversation_id uuid, p_hidden boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_access_conversation(p_conversation_id) then
    raise exception 'Conversation not found' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.conversations c
    join public.channels ch on ch.id = c.channel_id
    where c.id = p_conversation_id and ch.is_general
  ) then
    raise exception 'A team''s main channel can''t be hidden' using errcode = '22023';
  end if;
  insert into public.conversation_user_state (conversation_id, user_id, hidden_at)
  values (p_conversation_id, auth.uid(), case when p_hidden then now() end)
  on conflict (conversation_id, user_id)
  do update set hidden_at = case when p_hidden then now() end;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Call history: each person can delete calls from their own history.
--    (The calls stay for the other people and for admins' reports.)
-- ---------------------------------------------------------------------------
create table if not exists public.call_history_hidden (
  user_id uuid not null references public.profiles (id) on delete cascade,
  call_id uuid not null references public.calls (id) on delete cascade,
  hidden_at timestamptz not null default now(),
  primary key (user_id, call_id)
);

alter table public.call_history_hidden enable row level security;

drop policy if exists "See my own deleted call history" on public.call_history_hidden;
create policy "See my own deleted call history"
  on public.call_history_hidden for select to authenticated
  using (user_id = (select auth.uid()));

-- Delete the given calls from my history (only calls I can see that have ended).
create or replace function public.delete_call_history(p_call_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if not public.is_active_member() then
    raise exception 'Your account is not active' using errcode = '42501';
  end if;
  insert into public.call_history_hidden (user_id, call_id)
  select auth.uid(), c.id
  from public.calls c
  where c.id = any (coalesce(p_call_ids, '{}'))
    and c.status = 'ended'
    and public.can_access_conversation(c.conversation_id)
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Clear my whole call history (ended calls only; a live call stays until it ends).
create or replace function public.clear_call_history()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if not public.is_active_member() then
    raise exception 'Your account is not active' using errcode = '42501';
  end if;
  insert into public.call_history_hidden (user_id, call_id)
  select auth.uid(), c.id
  from public.calls c
  where c.status = 'ended' and public.can_access_conversation(c.conversation_id)
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Polls: a chat message (the question as its text) plus a poll with options.
--    Members vote (one or several options); results are live. Anonymous polls
--    show only counts; otherwise everyone in the chat sees who voted for what.
-- ---------------------------------------------------------------------------
create table if not exists public.polls (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  message_id uuid unique references public.messages (id) on delete set null,
  creator_id uuid references public.profiles (id) on delete set null,
  question text not null check (char_length(btrim(question)) between 1 and 300),
  allow_multiple boolean not null default false,
  anonymous boolean not null default false,
  closes_at timestamptz,
  closed_at timestamptz,
  vote_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists polls_conversation_idx on public.polls (conversation_id, created_at desc);

create table if not exists public.poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.polls (id) on delete cascade,
  position integer not null,
  label text not null check (char_length(btrim(label)) between 1 and 120),
  unique (poll_id, position)
);

create table if not exists public.poll_votes (
  poll_id uuid not null references public.polls (id) on delete cascade,
  option_id uuid not null references public.poll_options (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (option_id, user_id)
);

create index if not exists poll_votes_poll_idx on public.poll_votes (poll_id, user_id);

drop trigger if exists polls_updated_at on public.polls;
create trigger polls_updated_at before update on public.polls
  for each row execute function public.set_updated_at();

alter table public.polls enable row level security;
alter table public.poll_options enable row level security;
alter table public.poll_votes enable row level security;

drop policy if exists "Polls visible to chat members" on public.polls;
create policy "Polls visible to chat members"
  on public.polls for select to authenticated
  using (public.can_access_conversation(conversation_id));

drop policy if exists "Poll options visible with the poll" on public.poll_options;
create policy "Poll options visible with the poll"
  on public.poll_options for select to authenticated
  using (exists (select 1 from public.polls p where p.id = poll_id and public.can_access_conversation(p.conversation_id)));

-- Votes are read through poll_results() (which hides voters of anonymous polls); I can see my own.
drop policy if exists "See my own votes" on public.poll_votes;
create policy "See my own votes"
  on public.poll_votes for select to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.create_poll(
  p_message_id uuid,
  p_question text,
  p_options text[],
  p_allow_multiple boolean default false,
  p_anonymous boolean default false,
  p_closes_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.messages%rowtype;
  v_id uuid;
  v_opts text[];
begin
  select * into v_msg from public.messages where id = p_message_id;
  if v_msg.id is null or v_msg.sender_id is distinct from auth.uid() or v_msg.deleted_at is not null then
    raise exception 'Message not found' using errcode = '42501';
  end if;
  if not public.can_post_to_conversation(v_msg.conversation_id) then
    raise exception 'You can''t post in this conversation' using errcode = '42501';
  end if;
  select coalesce(array_agg(btrim(o) order by i), '{}') into v_opts
  from unnest(coalesce(p_options, '{}')) with ordinality as t(o, i)
  where btrim(o) <> '';
  if cardinality(v_opts) < 2 or cardinality(v_opts) > 10 then
    raise exception 'A poll needs 2 to 10 options' using errcode = '22023';
  end if;
  if (select count(distinct lower(x)) from unnest(v_opts) as x) <> cardinality(v_opts) then
    raise exception 'Options must be different' using errcode = '22023';
  end if;
  if p_closes_at is not null and p_closes_at <= now() then
    raise exception 'The closing time must be in the future' using errcode = '22023';
  end if;

  insert into public.polls (conversation_id, message_id, creator_id, question, allow_multiple, anonymous, closes_at)
  values (v_msg.conversation_id, p_message_id, auth.uid(), btrim(p_question), coalesce(p_allow_multiple, false), coalesce(p_anonymous, false), p_closes_at)
  returning id into v_id;

  insert into public.poll_options (poll_id, position, label)
  select v_id, i::integer, o from unnest(v_opts) with ordinality as t(o, i);

  perform public.write_audit('poll.created', 'poll', v_id::text, jsonb_build_object('options', cardinality(v_opts)));
  return v_id;
end;
$$;

-- Set my vote(s): replaces my previous choice; an empty list removes my vote.
create or replace function public.vote_poll(p_poll_id uuid, p_option_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls%rowtype;
  v_ids uuid[];
begin
  select * into v_poll from public.polls where id = p_poll_id for update;
  if v_poll.id is null or not public.can_access_conversation(v_poll.conversation_id) then
    raise exception 'Poll not found' using errcode = '42501';
  end if;
  if not public.can_post_to_conversation(v_poll.conversation_id) then
    raise exception 'You can''t vote in this conversation' using errcode = '42501';
  end if;
  if v_poll.closed_at is not null or (v_poll.closes_at is not null and v_poll.closes_at <= now()) then
    raise exception 'This poll is closed' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_option_ids, '{}')) as x where x is not null;
  if not v_poll.allow_multiple and cardinality(v_ids) > 1 then
    raise exception 'Choose one option' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_ids) as x where not exists (select 1 from public.poll_options o where o.id = x and o.poll_id = p_poll_id)) then
    raise exception 'Unknown option' using errcode = '22023';
  end if;

  delete from public.poll_votes where poll_id = p_poll_id and user_id = auth.uid();
  insert into public.poll_votes (poll_id, option_id, user_id)
  select p_poll_id, x, auth.uid() from unnest(v_ids) as x;

  -- Touch the poll so everyone's card refreshes (live), with the number of voters.
  update public.polls
    set vote_count = (select count(distinct user_id) from public.poll_votes where poll_id = p_poll_id)
    where id = p_poll_id;
end;
$$;

-- The creator (or an admin) can close a poll early.
create or replace function public.close_poll(p_poll_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.polls set closed_at = now()
  where id = p_poll_id and closed_at is null
    and (creator_id = auth.uid() or public.is_admin())
    and public.can_access_conversation(conversation_id);
  if not found then
    raise exception 'Only the person who created the poll can close it' using errcode = '42501';
  end if;
  perform public.write_audit('poll.closed', 'poll', p_poll_id::text, '{}'::jsonb);
end;
$$;

-- Results for polls I can see: counts per option, whether I chose it, and who voted
-- (left out for anonymous polls).
create or replace function public.poll_results(p_poll_ids uuid[])
returns table (poll_id uuid, option_id uuid, votes integer, mine boolean, voter_ids uuid[])
language sql
stable
security definer
set search_path = ''
as $$
  select o.poll_id, o.id,
         count(v.user_id)::integer,
         coalesce(bool_or(v.user_id = auth.uid()), false),
         case when p.anonymous then null else coalesce(array_agg(v.user_id) filter (where v.user_id is not null), '{}') end
  from public.poll_options o
  join public.polls p on p.id = o.poll_id
  left join public.poll_votes v on v.option_id = o.id
  where o.poll_id = any (coalesce(p_poll_ids, '{}'))
    and public.can_access_conversation(p.conversation_id)
  group by o.poll_id, o.id, p.anonymous;
$$;

revoke execute on function public.delete_call_history(uuid[]) from public, anon;
revoke execute on function public.clear_call_history() from public, anon;
revoke execute on function public.create_poll(uuid, text, text[], boolean, boolean, timestamptz) from public, anon;
revoke execute on function public.vote_poll(uuid, uuid[]) from public, anon;
revoke execute on function public.close_poll(uuid) from public, anon;
revoke execute on function public.poll_results(uuid[]) from public, anon;
grant execute on function public.delete_call_history(uuid[]) to authenticated;
grant execute on function public.clear_call_history() to authenticated;
grant execute on function public.create_poll(uuid, text, text[], boolean, boolean, timestamptz) to authenticated;
grant execute on function public.vote_poll(uuid, uuid[]) to authenticated;
grant execute on function public.close_poll(uuid) to authenticated;
grant execute on function public.poll_results(uuid[]) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'polls') then
      alter publication supabase_realtime add table public.polls;
    end if;
  end if;
end;
$$;
