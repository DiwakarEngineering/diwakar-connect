-- Deleting posts made by other apps (incoming webhooks, e.g. the daily Team
-- Performance from Diwakar Suite). Those messages have no sender, so the normal
-- "delete your own message" rule never matches: team owners and administrators
-- of the channel (the people who can manage its webhooks) may delete them.

create or replace function public.delete_app_message(p_message_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_msg public.messages%rowtype;
begin
  select * into v_msg from public.messages m where m.id = p_message_id;
  if v_msg.id is null or not public.can_access_conversation(v_msg.conversation_id) then
    raise exception 'Message not found' using errcode = '42501';
  end if;
  -- App posts: ordinary messages without a sender (system notices have kind 'system').
  if v_msg.sender_id is not null or v_msg.kind <> 'user' then
    raise exception 'Only posts made by other apps can be deleted this way' using errcode = '42501';
  end if;
  if not (public.is_admin() or public.can_manage_webhooks(v_msg.conversation_id)) then
    raise exception 'Only team owners and administrators can delete app posts' using errcode = '42501';
  end if;
  if v_msg.deleted_at is not null then
    return;
  end if;

  update public.messages
     set deleted_at = now(),
         deleted_by = auth.uid(),
         body = '',
         mentions = '{}',
         sticker = null,
         pinned_at = null,
         pinned_by = null
   where id = p_message_id;
  delete from public.message_cards where message_id = p_message_id;
  perform public.write_audit('message.app_deleted', 'message', p_message_id::text, jsonb_build_object('conversation_id', v_msg.conversation_id));
end;
$$;

revoke execute on function public.delete_app_message(uuid) from public, anon;
grant execute on function public.delete_app_message(uuid) to authenticated;

-- Let the API see the new function straight away.
notify pgrst, 'reload schema';
