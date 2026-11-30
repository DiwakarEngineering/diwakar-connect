-- Diwakar Connect - approvals, bills and documents in chat.
--
-- A request is a chat message (its body is a short summary, its files are the bill /
-- documents) plus an approval_requests row linked to that message. People picked as
-- approvers (members of that chat) approve, reject or ask for changes; everyone picked
-- must approve. A bill or document can also be shared without needing approval.
-- Decisions are final and written to the audit log. Additive and safe to run more than once.

create table if not exists public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  message_id uuid unique references public.messages (id) on delete set null,
  requester_id uuid references public.profiles (id) on delete set null,
  kind text not null check (kind in ('general', 'bill', 'document')),
  title text not null check (char_length(btrim(title)) between 1 and 160),
  details text check (details is null or char_length(details) <= 2000),
  amount numeric(14, 2) check (amount is null or amount >= 0),
  tax_amount numeric(14, 2) check (tax_amount is null or tax_amount >= 0),
  currency text not null default 'INR' check (char_length(currency) = 3),
  vendor text check (vendor is null or char_length(vendor) <= 120),
  bill_number text check (bill_number is null or char_length(bill_number) <= 60),
  bill_date date,
  project text check (project is null or char_length(project) <= 120),
  category text check (category is null or char_length(category) <= 40),
  due_at timestamptz,
  needs_approval boolean not null default true,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'changes_requested', 'cancelled', 'shared')),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists approval_requests_conversation_idx on public.approval_requests (conversation_id, created_at desc);
create index if not exists approval_requests_requester_idx on public.approval_requests (requester_id, created_at desc);

create table if not exists public.approval_approvers (
  request_id uuid not null references public.approval_requests (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  decision text not null default 'pending' check (decision in ('pending', 'approved', 'rejected', 'changes_requested')),
  note text check (note is null or char_length(note) <= 500),
  decided_at timestamptz,
  primary key (request_id, user_id)
);

create index if not exists approval_approvers_user_idx on public.approval_approvers (user_id, decision);

drop trigger if exists approval_requests_updated_at on public.approval_requests;
create trigger approval_requests_updated_at
  before update on public.approval_requests
  for each row execute function public.set_updated_at();

-- Visible to everyone who can see the chat; changed only through the functions below.
alter table public.approval_requests enable row level security;
alter table public.approval_approvers enable row level security;

drop policy if exists "Approval requests visible to chat members" on public.approval_requests;
create policy "Approval requests visible to chat members"
  on public.approval_requests for select to authenticated
  using (public.can_access_conversation(conversation_id));

drop policy if exists "Approvers visible with the request" on public.approval_approvers;
create policy "Approvers visible with the request"
  on public.approval_approvers for select to authenticated
  using (exists (select 1 from public.approval_requests r where r.id = request_id and public.can_access_conversation(r.conversation_id)));

-- ---------------------------------------------------------------------------
-- Create: the caller sends the message (with files) first, then links it here.
-- ---------------------------------------------------------------------------
create or replace function public.create_approval_request(
  p_message_id uuid,
  p_kind text,
  p_title text,
  p_approver_ids uuid[] default '{}',
  p_details text default null,
  p_amount numeric default null,
  p_tax_amount numeric default null,
  p_vendor text default null,
  p_bill_number text default null,
  p_bill_date date default null,
  p_project text default null,
  p_category text default null,
  p_due_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.messages%rowtype;
  v_id uuid;
  v_approvers uuid[];
  v_name text;
  a uuid;
begin
  select * into v_msg from public.messages where id = p_message_id;
  if v_msg.id is null or v_msg.sender_id is distinct from auth.uid() or v_msg.deleted_at is not null then
    raise exception 'Message not found' using errcode = '42501';
  end if;
  if not public.can_post_to_conversation(v_msg.conversation_id) then
    raise exception 'You can''t post in this conversation' using errcode = '42501';
  end if;
  if exists (select 1 from public.approval_requests where message_id = p_message_id) then
    raise exception 'This message already has a request' using errcode = '23505';
  end if;
  if p_kind not in ('general', 'bill', 'document') then
    raise exception 'Unknown request type' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct x), '{}') into v_approvers
  from unnest(coalesce(p_approver_ids, '{}')) as x
  where x is not null;
  if auth.uid() = any (v_approvers) then
    raise exception 'You can''t approve your own request' using errcode = '22023';
  end if;
  if cardinality(v_approvers) > 10 then
    raise exception 'Choose up to 10 approvers' using errcode = '22023';
  end if;
  if p_kind = 'general' and cardinality(v_approvers) = 0 then
    raise exception 'Choose who should approve' using errcode = '22023';
  end if;
  foreach a in array v_approvers loop
    if not public.user_can_access_conversation(v_msg.conversation_id, a) then
      raise exception 'Approvers must be members of this chat' using errcode = '22023';
    end if;
  end loop;

  insert into public.approval_requests (
    conversation_id, message_id, requester_id, kind, title, details, amount, tax_amount,
    vendor, bill_number, bill_date, project, category, due_at, needs_approval, status
  ) values (
    v_msg.conversation_id, p_message_id, auth.uid(), p_kind, btrim(p_title), nullif(btrim(p_details), ''),
    p_amount, p_tax_amount, nullif(btrim(p_vendor), ''), nullif(btrim(p_bill_number), ''), p_bill_date,
    nullif(btrim(p_project), ''), nullif(btrim(p_category), ''), p_due_at,
    cardinality(v_approvers) > 0, case when cardinality(v_approvers) > 0 then 'pending' else 'shared' end
  )
  returning id into v_id;

  insert into public.approval_approvers (request_id, user_id)
  select v_id, x from unnest(v_approvers) as x;

  select display_name into v_name from public.profiles where id = auth.uid();
  insert into public.notifications (user_id, kind, actor_id, conversation_id, message_id, title, body)
  select x, 'system', auth.uid(), v_msg.conversation_id, p_message_id,
         left(coalesce(v_name, 'A colleague') || ' needs your approval: ' || btrim(p_title), 200),
         case when p_amount is not null then left('Amount ₹' || to_char(p_amount + coalesce(p_tax_amount, 0), 'FM99,99,99,99,990.00'), 280) end
  from unnest(v_approvers) as x;

  perform public.write_audit('approval.created', 'approval_request', v_id::text,
    jsonb_build_object('kind', p_kind, 'approvers', cardinality(v_approvers)));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Decide: approve / reject / ask for changes. Everyone picked must approve;
-- one rejection rejects, one "changes" sends it back. Decisions are final.
-- ---------------------------------------------------------------------------
create or replace function public.decide_approval(p_request_id uuid, p_decision text, p_note text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.approval_requests%rowtype;
  v_status text;
  v_name text;
begin
  if p_decision not in ('approved', 'rejected', 'changes_requested') then
    raise exception 'Unknown decision' using errcode = '22023';
  end if;
  select * into v_req from public.approval_requests where id = p_request_id for update;
  if v_req.id is null or not public.can_access_conversation(v_req.conversation_id) then
    raise exception 'Request not found' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This request has already been decided' using errcode = '22023';
  end if;
  update public.approval_approvers
    set decision = p_decision, note = nullif(btrim(p_note), ''), decided_at = now()
    where request_id = p_request_id and user_id = auth.uid() and decision = 'pending';
  if not found then
    raise exception 'You aren''t an approver of this request (or you have already decided)' using errcode = '42501';
  end if;

  select case
    when bool_or(decision = 'rejected') then 'rejected'
    when bool_or(decision = 'changes_requested') then 'changes_requested'
    when bool_and(decision = 'approved') then 'approved'
    else 'pending'
  end into v_status
  from public.approval_approvers where request_id = p_request_id;

  update public.approval_requests
    set status = v_status, decided_at = case when v_status <> 'pending' then now() end
    where id = p_request_id;

  select display_name into v_name from public.profiles where id = auth.uid();
  if v_req.requester_id is not null then
    insert into public.notifications (user_id, kind, actor_id, conversation_id, message_id, title, body)
    values (
      v_req.requester_id, 'system', auth.uid(), v_req.conversation_id, v_req.message_id,
      left(coalesce(v_name, 'A colleague') || ' ' ||
        case p_decision when 'approved' then 'approved' when 'rejected' then 'rejected' else 'asked for changes to' end
        || ': ' || v_req.title, 200),
      left(nullif(btrim(p_note), ''), 280)
    );
  end if;

  perform public.write_audit('approval.' || p_decision, 'approval_request', p_request_id::text,
    jsonb_build_object('status', v_status));
  return v_status;
end;
$$;

-- The requester can withdraw a request that is still waiting.
create or replace function public.cancel_approval(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.approval_requests
    set status = 'cancelled', decided_at = now()
    where id = p_request_id and requester_id = auth.uid() and status = 'pending';
  if not found then
    raise exception 'Only the person who asked can withdraw a request that is still waiting' using errcode = '42501';
  end if;
  perform public.write_audit('approval.cancelled', 'approval_request', p_request_id::text, '{}'::jsonb);
end;
$$;

-- Approvals page / export: requests I must decide, requests I sent, bills, everything I can see.
create or replace function public.list_my_approvals(p_scope text default 'waiting', p_limit integer default 200)
returns table (
  id uuid,
  conversation_id uuid,
  message_id uuid,
  requester_id uuid,
  kind text,
  title text,
  details text,
  amount numeric,
  tax_amount numeric,
  vendor text,
  bill_number text,
  bill_date date,
  project text,
  category text,
  due_at timestamptz,
  status text,
  created_at timestamptz,
  decided_at timestamptz,
  my_decision text,
  approver_ids uuid[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.conversation_id, r.message_id, r.requester_id, r.kind, r.title, r.details, r.amount, r.tax_amount,
         r.vendor, r.bill_number, r.bill_date, r.project, r.category, r.due_at, r.status, r.created_at, r.decided_at,
         mine.decision as my_decision,
         coalesce((select array_agg(a.user_id) from public.approval_approvers a where a.request_id = r.id), '{}') as approver_ids
  from public.approval_requests r
  left join public.approval_approvers mine on mine.request_id = r.id and mine.user_id = auth.uid()
  where public.is_active_member()
    and public.can_access_conversation(r.conversation_id)
    and case coalesce(p_scope, 'waiting')
      when 'waiting' then mine.decision = 'pending' and r.status = 'pending'
      when 'sent' then r.requester_id = auth.uid()
      when 'bills' then r.kind = 'bill' and (r.requester_id = auth.uid() or mine.user_id is not null)
      else r.requester_id = auth.uid() or mine.user_id is not null
    end
  order by r.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
$$;

revoke execute on function public.create_approval_request(uuid, text, text, uuid[], text, numeric, numeric, text, text, date, text, text, timestamptz) from public, anon;
revoke execute on function public.decide_approval(uuid, text, text) from public, anon;
revoke execute on function public.cancel_approval(uuid) from public, anon;
revoke execute on function public.list_my_approvals(text, integer) from public, anon;
grant execute on function public.create_approval_request(uuid, text, text, uuid[], text, numeric, numeric, text, text, date, text, text, timestamptz) to authenticated;
grant execute on function public.decide_approval(uuid, text, text) to authenticated;
grant execute on function public.cancel_approval(uuid) to authenticated;
grant execute on function public.list_my_approvals(text, integer) to authenticated;

-- Live updates for cards in open chats.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'approval_requests') then
      alter publication supabase_realtime add table public.approval_requests;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'approval_approvers') then
      alter publication supabase_realtime add table public.approval_approvers;
    end if;
  end if;
end;
$$;
