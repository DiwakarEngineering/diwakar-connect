"use client";

import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { MESSAGE_PAGE_SIZE } from "@/lib/constants";
import { onSessionCacheCleared, readCache } from "@/lib/session-cache";
import { MESSAGE_COLUMNS, type Message } from "./types";

/**
 * Gets a conversation ready before it is opened: the header details and the
 * latest messages are requested together when the pointer reaches a chat (or
 * at the click), instead of one after the other once its page is on screen.
 */

export const metaKey = (conversationId: string) => `conv-meta:${conversationId}`;
export const messagesKey = (conversationId: string) => `conv-messages:${conversationId}`;

/** A prepared answer is used only while it is this fresh. */
const FRESH_MS = 10_000;

function fetchOverview(conversationId: string) {
  return getSupabaseBrowserClient().rpc("get_conversation_overview", { p_conversation: conversationId }).then((r) => r);
}

/** The newest page, including messages from before "Clear chat history" (the caller hides those). */
function fetchLatest(conversationId: string) {
  return getSupabaseBrowserClient()
    .from("messages")
    .select(MESSAGE_COLUMNS)
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(MESSAGE_PAGE_SIZE)
    .then((r) => r);
}

type Prepared = { at: number; overview?: ReturnType<typeof fetchOverview>; latest?: ReturnType<typeof fetchLatest> };
const prepared = new Map<string, Prepared>();

/** Start loading a conversation that is about to be opened. */
export function prepareConversation(conversationId: string) {
  const now = Date.now();
  for (const [id, p] of prepared) if (now - p.at > FRESH_MS) prepared.delete(id);
  if (prepared.has(conversationId)) return;
  // Already remembered by this tab: it opens at once and refreshes itself.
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

// --- Messages that arrive while a conversation is still loading ---------------
// The app-wide live connection sees every message; a conversation being opened
// has its own live connection only a moment later, so it picks up the gap here.
const KEEP_LIVE_MS = 60_000;
let live: { at: number; message: Message }[] = [];

export function noteLiveMessage(message: Message & { search?: unknown }) {
  const now = Date.now();
  const clean = { ...message };
  delete clean.search;
  live = live.filter((l) => now - l.at < KEEP_LIVE_MS).slice(-199);
  live.push({ at: now, message: clean });
}
export function liveMessages(conversationId: string): Message[] {
  return live.filter((l) => l.message.conversation_id === conversationId).map((l) => l.message);
}

// --- Channel -> conversation --------------------------------------------------
const channelConversations = new Map<string, string>();
export function noteChannel(channelId: string, conversationId: string) {
  channelConversations.set(channelId, conversationId);
}
export function conversationOfChannel(channelId: string) {
  return channelConversations.get(channelId);
}

onSessionCacheCleared(() => {
  prepared.clear();
  channelConversations.clear();
  live = [];
});
