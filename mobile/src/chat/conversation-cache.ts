import type { Tables } from "@/lib/database.types";
import { dropCache, onSessionCacheCleared, readCache, writeCache } from "@/lib/session-cache";
import { supabase } from "@/lib/supabase";

/**
 * Gets a conversation ready as it is tapped: the header details and the latest
 * messages are requested together, instead of one after the other once its
 * screen is up (same as the website).
 */
export type MessageRow = Omit<Tables<"messages">, "search">;
type Answer<T> = { data: T | null; error: { code?: string; message: string } | null };

export const metaKey = (conversationId: string) => `conv-meta:${conversationId}`;
export const messagesKey = (conversationId: string) => `conv-messages:${conversationId}`;
export const PAGE = 40;

const BASE = "id, conversation_id, sender_id, kind, body, reply_to_id, mentions, created_at, edited_at, deleted_at, deleted_by";
const UPGRADED = `${BASE}, pinned_at, pinned_by, forwarded_from_id, sticker`;
// Set once we know whether the chat-workspace migration is applied.
let columns: string | null = null;
export const supportsUpgrade = () => columns === UPGRADED;

export async function selectMessages(build: (cols: string) => unknown): Promise<Answer<MessageRow[]>> {
  const run = (cols: string) => build(cols) as PromiseLike<Answer<MessageRow[]>>;
  const first = await run(columns ?? UPGRADED);
  if (first.error?.code === "42703" && columns !== BASE) {
    columns = BASE;
    return run(BASE);
  }
  if (!first.error && !columns) columns = UPGRADED;
  return first;
}

/** What get_conversation_overview returns (the parts the app uses). */
export type Overview = {
  conversation: Tables<"conversations">;
  can_post: boolean | null;
  /** For channels: I own the team or I'm an administrator. */
  can_manage_team?: boolean | null;
  user_state: { cleared_at: string | null } | null;
  channel: { name: string } | null;
  team: { name: string } | null;
  members: { user_id: string; left_at: string | null }[];
};

async function fetchOverview(conversationId: string): Promise<Answer<Overview>> {
  const { data, error } = await supabase.rpc("get_conversation_overview", { p_conversation: conversationId });
  return { data: data as Overview | null, error };
}

/** The newest page, including messages from before "Delete chat" (the caller hides those). */
function fetchLatest(conversationId: string) {
  return selectMessages((cols) =>
    supabase
      .from("messages")
      .select(cols)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PAGE),
  );
}

/** A prepared answer is used only while it is this fresh. */
const FRESH_MS = 10_000;
type Prepared = { at: number; overview?: Promise<Answer<Overview>>; latest?: Promise<Answer<MessageRow[]>> };
const prepared = new Map<string, Prepared>();

/** Start loading a conversation that is about to be opened. */
export function prepareConversation(conversationId: string) {
  const now = Date.now();
  for (const [id, p] of prepared) if (now - p.at > FRESH_MS) prepared.delete(id);
  if (prepared.has(conversationId)) return;
  // Already remembered: it opens at once and refreshes itself.
  if (readCache(metaKey(conversationId)) && readCache(messagesKey(conversationId))) return;
  prepared.set(conversationId, { at: now, overview: fetchOverview(conversationId), latest: fetchLatest(conversationId) });
}

function take<K extends "overview" | "latest">(conversationId: string, what: K): Prepared[K] {
  const p = prepared.get(conversationId);
  if (!p || Date.now() - p.at > FRESH_MS) return undefined;
  const answer = p[what];
  delete p[what];
  return answer;
}

/** The prepared answer if there is one, otherwise a new request. */
export function loadOverview(conversationId: string) {
  return take(conversationId, "overview") ?? fetchOverview(conversationId);
}
export function loadLatestPage(conversationId: string) {
  return take(conversationId, "latest") ?? fetchLatest(conversationId);
}

/** The chat was deleted for me: its old messages must not show again. */
export function forgetConversation(conversationId: string) {
  prepared.delete(conversationId);
  dropCache(metaKey(conversationId));
  dropCache(messagesKey(conversationId));
}

// --- Messages that arrive while a conversation is still loading ---------------
// The app-wide live connection sees every message; a conversation being opened
// has its own live connection only a moment later, so it picks up the gap here.
const KEEP_LIVE_MS = 60_000;
let live: { at: number; message: MessageRow }[] = [];

export function noteLiveMessage(message: MessageRow & { search?: unknown }) {
  const now = Date.now();
  const clean = { ...message };
  delete clean.search;
  live = live.filter((l) => now - l.at < KEEP_LIVE_MS).slice(-199);
  live.push({ at: now, message: clean });
  // A remembered chat that isn't open right now shows it too, as soon as it is opened.
  const key = messagesKey(clean.conversation_id);
  const remembered = readCache<{ messages: Map<string, MessageRow> }>(key);
  if (remembered && !remembered.messages.has(clean.id)) writeCache(key, { ...remembered, messages: new Map(remembered.messages).set(clean.id, clean) });
}
export function liveMessages(conversationId: string): MessageRow[] {
  return live.filter((l) => l.message.conversation_id === conversationId).map((l) => l.message);
}

onSessionCacheCleared(() => {
  prepared.clear();
  live = [];
});
