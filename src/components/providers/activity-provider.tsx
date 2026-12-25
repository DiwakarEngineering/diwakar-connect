"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { RpcRow, Tables } from "@/lib/database.types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useToast } from "@/components/ui/toast";
import { useSession } from "@/components/providers/session-provider";
import { usePeople } from "@/components/providers/people-provider";
import { playChime, primeAudioOnInteraction } from "@/lib/sounds";
import { friendlyError } from "@/lib/errors";
import { reuseRows } from "@/lib/session-cache";
import { noteChannel, noteLiveMessage } from "@/components/conversation/conversation-cache";

export type ChatRow = RpcRow<"list_my_conversations">;
export type MyChannelRow = RpcRow<"list_my_channels">;

type ConvInfo = { title: string; muted: boolean; kind: Tables<"conversations">["kind"]; href: string };

type ActivityData = {
  unreadNotifications: number;
  unreadChats: number;
  unreadChannels: number;
  /** My chats and channels, most recent first (null until loaded). One copy for the whole app. */
  chats: ChatRow[] | null;
  /** The channels of my teams (null until loaded). */
  channels: MyChannelRow[] | null;
  /** Why the lists couldn't be loaded, if they couldn't. */
  listError: string | null;
  /** Bumps when notifications arrive or change. */
  notificationTick: number;
  /**
   * Bumps after the unread counts are reloaded following new messages
   * (at most about once a second, however many messages arrive).
   */
  messageTick: number;
  /** Bumps after every refresh (e.g. a chat was pinned, muted or favourited elsewhere). */
  version: number;
};

type ActivityActions = {
  /** Reload the counts and lists soon (many calls in a second share one reload). */
  refresh: () => void;
  /** Reload them now. */
  reload: () => Promise<void>;
  /** Show a conversation as read at once; call the returned function when the server knows. */
  showAsRead: (conversationId: string) => () => void;
};

const ActivityContext = createContext<ActivityData | null>(null);
const ActionsContext = createContext<ActivityActions | null>(null);

export const BROWSER_NOTIFICATIONS_KEY = "dc:browser-notifications";

/** New messages within this window share one reload of the counts and lists. */
const REFRESH_DELAY_MS = 1000;
/** In a background tab nobody is looking at the lists: reload them less often. */
const HIDDEN_REFRESH_DELAY_MS = 10_000;
/** Back after this long in the background: reload in case the connection slept. */
const STALE_AFTER_MS = 60_000;

function browserNotificationsEnabled() {
  try {
    return (
      typeof Notification !== "undefined" &&
      Notification.permission === "granted" &&
      window.localStorage.getItem(BROWSER_NOTIFICATIONS_KEY) === "on"
    );
  } catch {
    return false;
  }
}

/**
 * Live unread counts for navigation badges, plus in-app alerts for new
 * notifications (calls get a "Join" action).
 */
export function ActivityProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const supabase = getSupabaseBrowserClient();
  const router = useRouter();
  const pathname = usePathname();
  const { push } = useToast();
  const { session } = useSession();
  const { people, ensure } = usePeople();
  const convInfo = useRef(new Map<string, ConvInfo>());
  // Read the latest values inside long-lived realtime callbacks.
  const live = useRef({ pathname, dnd: false, people });
  live.current = { pathname, dnd: session.profile.availability === "do_not_disturb", people };

  useEffect(() => primeAudioOnInteraction(), []);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [chats, setChats] = useState<ChatRow[] | null>(null);
  const [channels, setChannels] = useState<MyChannelRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [notificationTick, setNotificationTick] = useState(0);
  const [version, setVersion] = useState(0);
  const timer = useRef<number | null>(null);
  const deliveredTimer = useRef<number | null>(null);

  // "Delivered" receipts: tell the server this device has received new messages
  // (at most every 3 seconds).
  const markDelivered = useCallback(() => {
    if (deliveredTimer.current !== null) return;
    deliveredTimer.current = window.setTimeout(() => {
      deliveredTimer.current = null;
      void supabase.rpc("mark_conversations_delivered");
    }, 3000);
  }, [supabase]);

  // Conversations opened here whose "read" mark may not be in the next reload yet.
  // doneAt: the reload number from which the server's own count can be trusted.
  const readHere = useRef(new Map<string, { doneAt: number }>());
  const loadNumber = useRef(0);
  const appliedNumber = useRef(0);
  const lastLoadAt = useRef(0);

  const load = useCallback(async () => {
    const number = ++loadNumber.current;
    lastLoadAt.current = Date.now();
    const [notifications, chatRes, channelRes] = await Promise.all([
      supabase.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).is("read_at", null),
      supabase.rpc("list_my_conversations", { p_limit: 300 }),
      supabase.rpc("list_my_channels"),
    ]);
    // A slower, older answer must not overwrite a newer one.
    if (number < appliedNumber.current) return;
    appliedNumber.current = number;
    for (const [id, r] of readHere.current) if (number >= r.doneAt) readHere.current.delete(id);
    const asRead = <T extends { conversation_id: string; unread_count: number }>(rows: T[]) =>
      readHere.current.size ? rows.map((r) => (r.unread_count > 0 && readHere.current.has(r.conversation_id) ? { ...r, unread_count: 0 } : r)) : rows;

    if (notifications.count !== null) setUnreadNotifications(notifications.count);
    if (chatRes.data) {
      const rows = asRead(chatRes.data);
      setChats((prev) => reuseRows(prev, rows, (r) => r.conversation_id));
      convInfo.current = new Map(
        rows.map((c) => [
          c.conversation_id,
          {
            title: c.title,
            muted: c.is_muted,
            kind: c.kind,
            href: c.kind === "channel" && c.team_id && c.channel_id ? `/teams/${c.team_id}/${c.channel_id}` : `/chat/${c.conversation_id}`,
          },
        ]),
      );
    }
    if (channelRes.data) {
      const rows = asRead(channelRes.data);
      for (const c of rows) noteChannel(c.channel_id, c.conversation_id);
      setChannels((prev) => reuseRows(prev, rows, (r) => r.channel_id));
    }
    const failed = chatRes.error ?? channelRes.error;
    setListError(failed ? friendlyError(failed, "Couldn't load chats.") : null);
    setVersion((v) => v + 1);
  }, [supabase, userId]);

  const unreadChats = useMemo(
    // Channels are counted separately (unreadChannels).
    () => (chats ?? []).filter((c) => c.unread_count > 0 && !c.is_muted && c.kind !== "channel").length,
    [chats],
  );
  const unreadChannels = useMemo(() => (channels ?? []).filter((c) => c.unread_count > 0).length, [channels]);

  const reload = useCallback(async () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    await load();
  }, [load]);

  const refresh = useCallback(() => {
    if (timer.current !== null) return;
    timer.current = window.setTimeout(
      () => {
        timer.current = null;
        void load();
      },
      document.visibilityState === "hidden" ? HIDDEN_REFRESH_DELAY_MS : REFRESH_DELAY_MS,
    );
  }, [load]);

  const showAsRead = useCallback((conversationId: string) => {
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
  }, []);

  useEffect(() => {
    void load();
    void supabase.rpc("mark_conversations_delivered");
  }, [load, supabase]);

  // Coming back to the tab: show the latest straight away.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (timer.current !== null || Date.now() - lastLoadAt.current > STALE_AFTER_MS) void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  /** Sound + desktop alert for a new direct/group message (not muted, not the chat on screen, not in DND). */
  const alertForMessage = useCallback(
    (m: Tables<"messages">) => {
      if (m.kind !== "user" || live.current.dnd) return;
      const info = convInfo.current.get(m.conversation_id);
      if (!info || info.muted || info.kind === "channel") return;
      const viewing = document.visibilityState === "visible" && live.current.pathname === info.href;
      if (viewing) return;
      // Mentions get their own (notification) alert.
      if (m.mentions?.includes(userId)) return;
      playChime("message");
      if (document.visibilityState === "hidden" && browserNotificationsEnabled()) {
        if (m.sender_id) ensure([m.sender_id]);
        const sender = m.sender_id ? live.current.people.get(m.sender_id)?.display_name : undefined;
        const title = info.kind === "direct" ? (sender ?? info.title) : `${sender ?? "New message"} in ${info.title}`;
        const body = m.body ? m.body.slice(0, 140) : m.sticker ? "Sent a sticker" : "Sent an attachment";
        try {
          const note = new Notification(title, { body, tag: `msg-${m.conversation_id}` });
          note.onclick = () => {
            window.focus();
            router.push(info.href);
            note.close();
          };
        } catch {
          // Some browsers only allow notifications from a service worker.
        }
      }
    },
    [ensure, router, userId],
  );

  useEffect(() => {
    let dropped = false;
    const channel = supabase
      .channel(`activity:${userId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` },
        (payload) => {
          const n = payload.new as Tables<"notifications">;
          setNotificationTick((t) => t + 1);
          refresh();
          // Do not disturb: badges still update, but no pop-ups, sounds or desktop alerts.
          if (live.current.dnd) return;
          if (n.kind !== "call") playChime(n.kind === "mention" ? "mention" : "message");
          // Incoming calls get the ringing popup (IncomingCall) instead of a toast.
          if (n.kind !== "call") {
            const href = n.call_id && n.conversation_id ? `/chat/${n.conversation_id}` : null;
            push({
              tone: "info",
              title: n.title,
              description: n.body ?? undefined,
              action: href ? { label: "Open chat", onClick: () => router.push(href) } : undefined,
            });
          }
          if (document.visibilityState === "hidden" && browserNotificationsEnabled()) {
            try {
              new Notification(n.title, { body: n.body ?? undefined, tag: n.id });
            } catch {
              // Some browsers only allow notifications from a service worker.
            }
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` },
        () => {
          setNotificationTick((t) => t + 1);
          refresh();
        },
      )
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (payload) => {
        const m = payload.new as Tables<"messages">;
        noteLiveMessage(m);
        // One reload of the counts (and of the lists that follow `version`) per
        // burst of messages, instead of several reloads for every message.
        refresh();
        if (m.sender_id !== userId) {
          markDelivered();
          alertForMessage(m);
        }
      })
      .subscribe((status) => {
        // After a lost connection, catch up on what arrived meanwhile.
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") dropped = true;
        else if (status === "SUBSCRIBED" && dropped) {
          dropped = false;
          refresh();
        }
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [alertForMessage, markDelivered, push, refresh, router, supabase, userId]);

  // Lists reload when `version` changes; messageTick is the same value so that
  // a list following both reloads once, not twice.
  const value = useMemo(
    () => ({ unreadNotifications, unreadChats, unreadChannels, chats, channels, listError, notificationTick, messageTick: version, version }),
    [channels, chats, listError, notificationTick, unreadChannels, unreadChats, unreadNotifications, version],
  );
  const actions = useMemo(() => ({ refresh, reload, showAsRead }), [refresh, reload, showAsRead]);
  return (
    <ActionsContext.Provider value={actions}>
      <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>
    </ActionsContext.Provider>
  );
}

/** Live counts and lists: the component is redrawn whenever they change. */
export function useActivity() {
  const ctx = useContext(ActivityContext);
  if (!ctx) throw new Error("useActivity must be used inside ActivityProvider");
  return ctx;
}

/** Only the actions (stable), for components that don't show the counts or lists. */
export function useActivityActions() {
  const ctx = useContext(ActionsContext);
  if (!ctx) throw new Error("useActivityActions must be used inside ActivityProvider");
  return ctx;
}
