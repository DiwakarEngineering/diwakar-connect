import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { router, usePathname } from "expo-router";
import * as Haptics from "expo-haptics";
import type { RpcRow, Tables } from "@/lib/database.types";
import { prepareChannelSettings } from "@/lib/channel-settings";
import { reuseRows, useCachedState } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import { playChime, startRingtone, stopRingtone } from "@/lib/sounds";
import { noteLiveMessage } from "@/chat/conversation-cache";
import { warmChats } from "@/chat/warm-chats";

export type IncomingCall = {
  notificationId: string;
  callId: string | null;
  conversationId: string;
  actorId: string | null;
  title: string;
  media: "audio" | "video";
};

export type ChatRow = RpcRow<"list_my_conversations">;
export type ChannelRow = RpcRow<"list_my_channels">;

type Badges = { unreadChats: number; unreadNotifications: number };
type Lists = {
  /** My chats and channels, most recent first (null until loaded). One copy for the whole app. */
  chats: ChatRow[] | null;
  /** The channels of my teams (null until loaded). */
  channels: ChannelRow[] | null;
  /** Why the lists couldn't be loaded, if they couldn't. */
  listError: string | null;
};
type Ringing = {
  incoming: IncomingCall | null;
  /** Answer the ringing call; pass "audio" to answer a video call with audio only. */
  answer: (media?: "audio" | "video") => void;
  decline: () => void;
};
type Actions = {
  /** Reload the counts and lists soon (many calls together share one reload). */
  refresh: () => void;
  /** Reload them now. */
  reload: () => Promise<void>;
  /** Show a conversation as read at once; call the returned function when the server knows. */
  showAsRead: (conversationId: string) => () => void;
};
// Separate, so a screen is redrawn only for the part it uses.
const BadgesContext = createContext<Badges | null>(null);
const ListsContext = createContext<Lists | null>(null);
const RingingContext = createContext<Ringing | null>(null);
const ActionsContext = createContext<Actions | null>(null);
/** New messages within this window share one reload. */
const REFRESH_DELAY_MS = 600;
const RING_FOR_MS = 35_000;

/**
 * My chats and channels, unread badges, new-message chimes and incoming calls while the app is open.
 * Incoming calls come from the same "call" notifications the website uses.
 */
export function ActivityProvider({ userId, dnd, children }: { userId: string; dnd: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const [chats, setChats] = useCachedState<ChatRow[] | null>("chats", null);
  const [channels, setChannels] = useCachedState<ChannelRow[] | null>("channels", null);
  const [listError, setListError] = useState<string | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [incoming, setIncoming] = useState<IncomingCall | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deliveredTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const muted = useRef(new Set<string>());
  const live = useRef({ pathname, dnd });
  useEffect(() => {
    live.current = { pathname, dnd };
  }, [pathname, dnd]);

  // Conversations opened here whose "read" mark may not be in the next reload yet.
  // doneAt: the reload number from which the server's own count can be trusted.
  const readHere = useRef(new Map<string, { doneAt: number }>());
  const loadNumber = useRef(0);
  const appliedNumber = useRef(0);

  const load = useCallback(async () => {
    const number = ++loadNumber.current;
    const [chatRes, channelRes, notes] = await Promise.all([
      supabase.rpc("list_my_conversations", { p_limit: 300 }),
      supabase.rpc("list_my_channels"),
      supabase.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).is("read_at", null),
    ]);
    // A slower, older answer must not overwrite a newer one.
    if (number < appliedNumber.current) return;
    appliedNumber.current = number;
    for (const [id, r] of readHere.current) if (number >= r.doneAt) readHere.current.delete(id);
    const asRead = <T extends { conversation_id: string; unread_count: number }>(rows: T[]) =>
      readHere.current.size ? rows.map((r) => (r.unread_count > 0 && readHere.current.has(r.conversation_id) ? { ...r, unread_count: 0 } : r)) : rows;
    if (chatRes.data) {
      const rows = asRead(chatRes.data);
      setChats((prev) => reuseRows(prev, rows, (r) => r.conversation_id));
    }
    if (channelRes.data) {
      const rows = asRead(channelRes.data);
      setChannels((prev) => reuseRows(prev, rows, (r) => r.channel_id));
    }
    const failed = chatRes.error ?? channelRes.error;
    setListError(failed ? friendlyError(failed, "Couldn't load chats.") : null);
    if (notes.count !== null) setUnreadNotifications(notes.count);
  }, [setChannels, setChats, userId]);

  // Muted chats don't chime.
  useEffect(() => {
    muted.current = new Set((chats ?? []).filter((c) => c.is_muted).map((c) => c.conversation_id));
  }, [chats]);
  const unreadChats = useMemo(() => (chats ?? []).filter((c) => c.unread_count > 0 && !c.is_muted && c.kind !== "channel").length, [chats]);

  const reload = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await load();
  }, [load]);

  const refresh = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void load();
    }, REFRESH_DELAY_MS);
  }, [load]);

  const showAsRead = useCallback(
    (conversationId: string) => {
      const mark = { doneAt: Infinity };
      readHere.current.set(conversationId, mark);
      const clear = <T extends { conversation_id: string; unread_count: number }>(rows: T[] | null) =>
        rows?.some((r) => r.conversation_id === conversationId && r.unread_count > 0)
          ? rows.map((r) => (r.conversation_id === conversationId ? { ...r, unread_count: 0 } : r))
          : rows;
      setChats(clear);
      setChannels(clear);
      return () => {
        // Any reload that starts from now on has the server's own answer.
        mark.doneAt = loadNumber.current + 1;
      };
    },
    [setChannels, setChats],
  );

  // "Delivered" receipts, at most every 3 seconds.
  const markDelivered = useCallback(() => {
    if (deliveredTimer.current) return;
    deliveredTimer.current = setTimeout(() => {
      deliveredTimer.current = null;
      void supabase.rpc("mark_conversations_delivered").then(() => undefined, () => undefined);
    }, 3000);
  }, []);

  useEffect(() => {
    // Once the lists are up to date: the rest that will probably be opened next.
    let later: ReturnType<typeof setTimeout> | undefined;
    const settle = () =>
      void load().then(() => {
        clearTimeout(later);
        later = setTimeout(() => {
          void prepareChannelSettings(userId);
          void warmChats(userId);
        }, 300);
      });
    settle();
    void supabase.rpc("mark_conversations_delivered").then(() => undefined, () => undefined);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        settle();
        void supabase.rpc("mark_conversations_delivered").then(() => undefined, () => undefined);
      }
    });
    return () => {
      clearTimeout(later);
      sub.remove();
    };
  }, [load, userId]);

  const stopRinging = useCallback(() => {
    stopRingtone();
    if (ringTimer.current) clearTimeout(ringTimer.current);
    ringTimer.current = null;
  }, []);

  useEffect(() => {
    const channel = supabase
      .channel(`m-activity:${userId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` }, (payload) => {
        const n = payload.new as Tables<"notifications">;
        refresh();
        if (n.kind === "call" && n.conversation_id) {
          // Do not disturb: the call still shows in Calls and the chat, but doesn't ring.
          if (live.current.dnd) return;
          setIncoming({
            notificationId: n.id,
            callId: n.call_id,
            conversationId: n.conversation_id,
            actorId: n.actor_id,
            title: n.title,
            media: /audio call/.test(n.title) ? "audio" : "video",
          });
          startRingtone();
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
          if (ringTimer.current) clearTimeout(ringTimer.current);
          ringTimer.current = setTimeout(() => {
            stopRingtone();
            setIncoming(null);
            // Record a missed call (needs the call-ringing migration; harmless without it).
            if (n.call_id) void supabase.rpc("respond_to_call", { p_call_id: n.call_id, p_response: "missed" }).then(() => undefined, () => undefined);
          }, RING_FOR_MS);
        }
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` }, () => refresh())
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (payload) => {
        const m = payload.new as Tables<"messages">;
        noteLiveMessage(m);
        refresh();
        if (m.sender_id === userId) return;
        markDelivered();
        const viewing = live.current.pathname === `/chat/${m.conversation_id}`;
        if (m.kind === "user" && !viewing && !live.current.dnd && !muted.current.has(m.conversation_id)) playChime();
      })
      // The caller hung up before I answered: stop ringing.
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "calls" }, (payload) => {
        const c = payload.new as Tables<"calls">;
        if (c.status === "ended") {
          setIncoming((cur) => {
            if (cur && cur.callId === c.id) {
              stopRingtone();
              return null;
            }
            return cur;
          });
        }
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [markDelivered, refresh, userId]);

  const answer = useCallback(
    (media?: "audio" | "video") => {
      if (!incoming) return;
      stopRinging();
      const call = incoming;
      setIncoming(null);
      void supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", call.notificationId);
      router.push({ pathname: "/call/[conversationId]", params: { conversationId: call.conversationId, media: media ?? call.media } });
    },
    [incoming, stopRinging],
  );

  const decline = useCallback(() => {
    if (!incoming) return;
    stopRinging();
    void supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", incoming.notificationId);
    // Tell the caller (their screen shows "Declined").
    if (incoming.callId) void supabase.rpc("respond_to_call", { p_call_id: incoming.callId, p_response: "declined" }).then(() => undefined, () => undefined);
    setIncoming(null);
  }, [incoming, stopRinging]);

  const badges = useMemo(() => ({ unreadChats, unreadNotifications }), [unreadChats, unreadNotifications]);
  const lists = useMemo(() => ({ chats, channels, listError }), [chats, channels, listError]);
  const ringing = useMemo(() => ({ incoming, answer, decline }), [incoming, answer, decline]);
  const actions = useMemo(() => ({ refresh, reload, showAsRead }), [refresh, reload, showAsRead]);
  return (
    <ActionsContext.Provider value={actions}>
      <ListsContext.Provider value={lists}>
        <BadgesContext.Provider value={badges}>
          <RingingContext.Provider value={ringing}>{children}</RingingContext.Provider>
        </BadgesContext.Provider>
      </ListsContext.Provider>
    </ActionsContext.Provider>
  );
}

function required<T>(value: T | null): T {
  if (!value) throw new Error("This must be used inside ActivityProvider");
  return value;
}
/** Unread counts for the tab bar. */
export const useBadges = () => required(useContext(BadgesContext));
/** My chats and channels. */
export const useLists = () => required(useContext(ListsContext));
/** The call that is ringing, if any. */
export const useRinging = () => required(useContext(RingingContext));
/** Reloading and "read" marks; never causes a redraw. */
export const useActivityActions = () => required(useContext(ActionsContext));
