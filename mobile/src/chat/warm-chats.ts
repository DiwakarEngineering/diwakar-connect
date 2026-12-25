import type { ChannelRow, ChatRow } from "@/providers/activity";
import { readCache, writeCache } from "@/lib/session-cache";
import { supabase } from "@/lib/supabase";
import { PAGE, loadLatestPage, loadOverview, messagesKey, metaKey } from "./conversation-cache";
import { metaFrom, type Attachment, type Reaction, type Remembered } from "./use-conversation";

/** How many of each: the ones someone is most likely to open next. */
const CHATS = 10;
const CHANNELS = 6;
const AT_ONCE = 2;
let running = false;

const isRemembered = (id: string) => !!readCache(metaKey(id)) && !!readCache(messagesKey(id));

const unreadFirst = (rows: { conversation_id: string; unread_count: number }[]) =>
  [...rows.filter((r) => r.unread_count > 0), ...rows.filter((r) => r.unread_count === 0)].map((r) => r.conversation_id);

/** Loads one conversation into memory. Returns false when the server can't be reached. */
async function warm(id: string, me: string): Promise<boolean> {
  const [overview, latest] = await Promise.all([loadOverview(id), loadLatestPage(id)]);
  if (overview.error || latest.error) return false;
  const o = overview.data;
  if (!o || (o.conversation.kind === "channel" && !o.channel)) return true;
  const meta = metaFrom(o, me);
  const after = meta.clearedAt ?? "-infinity";
  const page = latest.data ?? [];
  const list = page.filter((m) => after === "-infinity" || m.created_at > after);
  const ids = list.map((m) => m.id);
  const [r, a] = ids.length
    ? await Promise.all([supabase.from("message_reactions").select("*").in("message_id", ids), supabase.from("attachments").select("*").in("message_id", ids)])
    : [{ data: [] as Reaction[] }, { data: [] as Attachment[] }];
  // Opened, or signed out, meanwhile.
  if (isRemembered(id) || readCache<{ userId: string }>("session")?.userId !== me) return true;
  const reactions = new Map<string, Reaction[]>(ids.map((x) => [x, []]));
  for (const x of r.data ?? []) reactions.get(x.message_id)?.push(x);
  const attachments = new Map<string, Attachment[]>(ids.map((x) => [x, []]));
  for (const x of a.data ?? []) attachments.get(x.message_id)?.push(x);
  writeCache(metaKey(id), meta);
  writeCache(messagesKey(id), {
    messages: new Map(list.map((m) => [m.id, m])),
    reactions,
    attachments,
    hasMore: page.length === PAGE && list.length === page.length,
    after,
  } satisfies Remembered);
  return true;
}

/**
 * Loads the unread and most recent chats and channels quietly, a couple at a time, so that
 * the first tap on them shows the messages at once. Reading them here doesn't
 * mark anything as read, and nothing is saved on the phone.
 */
export async function warmChats(me: string) {
  if (running) return;
  running = true;
  try {
    const chats = (readCache<ChatRow[] | null>("chats") ?? []).filter((c) => c.kind !== "channel" && c.last_message_preview !== null);
    const channels = (readCache<ChannelRow[] | null>("channels") ?? [])
      .filter((c) => c.last_message_at && !c.channel_archived && !c.team_archived)
      .sort((a, b) => (b.last_message_at ?? "").localeCompare(a.last_message_at ?? ""));
    const next = [...unreadFirst(chats).slice(0, CHATS), ...unreadFirst(channels).slice(0, CHANNELS)];
    for (let i = 0; i < next.length; i += AT_ONCE) {
      const results = await Promise.all(next.slice(i, i + AT_ONCE).map((id) => (isRemembered(id) ? true : warm(id, me))));
      if (results.includes(false)) return;
    }
  } finally {
    running = false;
  }
}
