import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { File as FsFile } from "expo-file-system";
import type { Tables } from "@/lib/database.types";
import { readCache, reuseRows, writeCache } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import { newId, safeFileName } from "@/lib/storage";
import { PAGE, liveMessages, loadLatestPage, loadOverview, messagesKey, metaKey, prepareConversation, selectMessages, supportsUpgrade, type MessageRow, type Overview } from "./conversation-cache";

export type Message = MessageRow & { pending?: boolean; failed?: boolean };
export type Reaction = Tables<"message_reactions">;
export type Attachment = Tables<"attachments">;
export type LocalFile = { uri: string; name: string; mimeType: string; size: number };
export type SendInput = { body: string; mentions: string[]; replyToId: string | null; files: LocalFile[]; sticker?: string | null };

export type Meta = {
  id: string;
  kind: Tables<"conversations">["kind"];
  title: string;
  otherUserId: string | null;
  memberIds: string[];
  canPost: boolean;
  /** Channels: I own the team or I'm an administrator, so I can delete posts made by other apps. */
  canManage: boolean;
  clearedAt: string | null;
  channelName: string | null;
  channelId: string | null;
  teamName: string | null;
};

/** The header data out of the overview answer. */
export function metaFrom(o: Overview, me: string): Meta {
  const memberIds = o.members.filter((x) => !x.left_at).map((x) => x.user_id);
  const conv = o.conversation;
  return {
    id: conv.id,
    kind: conv.kind,
    title: conv.title ?? "",
    otherUserId: conv.kind === "direct" ? (memberIds.find((id) => id !== me) ?? me) : null,
    memberIds,
    canPost: !!o.can_post,
    canManage: !!o.can_manage_team,
    clearedAt: o.user_state?.cleared_at ?? null,
    channelName: o.channel?.name ?? null,
    channelId: conv.kind === "channel" ? (conv.channel_id ?? null) : null,
    teamName: o.team?.name ?? null,
  };
}

/** Conversation header data: kind, members, posting rights (the database is authoritative). */
export function useMeta(conversationId: string, me: string) {
  const [meta, setMetaState] = useState<Meta | null>(() => readCache<Meta>(metaKey(conversationId)) ?? null);
  const [error, setError] = useState<string | null>(null);
  const setMeta = useCallback((next: Meta) => {
    // Unchanged since last time: nothing to redraw.
    setMetaState((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    writeCache(metaKey(next.id), next);
  }, []);
  const load = useCallback(async () => {
    // The messages are asked for at the same time (useMessages picks them up).
    prepareConversation(conversationId);
    // One request (needs the 20261218000100_speed migration); the step-by-step
    // queries below are kept for a database that doesn't have it yet.
    const overview = await loadOverview(conversationId);
    if (!overview.error) {
      const o = overview.data;
      if (!o || (o.conversation.kind === "channel" && !o.channel)) {
        return setError("This conversation isn't available. It may have been removed, or you're not a member.");
      }
      setError(null);
      setMeta(metaFrom(o, me));
      return;
    }
    if (overview.error.code !== "PGRST202" && overview.error.code !== "42883") {
      // Already on screen (e.g. no connection just now): keep showing it.
      if (readCache(metaKey(conversationId))) return;
      return setError(friendlyError(overview.error));
    }

    const { data: c, error: e } = await supabase.from("conversations").select("*").eq("id", conversationId).maybeSingle();
    if (e) return setError(friendlyError(e));
    if (!c) return setError("This conversation isn't available. It may have been removed, or you're not a member.");
    const [{ data: canPost }, { data: st }, { data: canManage }] = await Promise.all([
      supabase.rpc("can_post_to_conversation", { p_conversation: conversationId }),
      supabase.from("conversation_user_state").select("cleared_at").eq("conversation_id", conversationId).eq("user_id", me).maybeSingle(),
      c.kind === "channel" ? supabase.rpc("can_manage_webhooks", { p_conversation_id: conversationId }) : Promise.resolve({ data: false }),
    ]);
    let memberIds: string[] = [];
    let channelName: string | null = null;
    let teamName: string | null = null;
    if (c.kind === "channel" && c.channel_id) {
      const { data: ch } = await supabase.from("channels").select("*").eq("id", c.channel_id).maybeSingle();
      if (ch) {
        channelName = ch.name;
        const [{ data: t }, members] = await Promise.all([
          supabase.from("teams").select("name").eq("id", ch.team_id).maybeSingle(),
          ch.visibility === "private"
            ? supabase.from("channel_members").select("user_id").eq("channel_id", ch.id)
            : supabase.from("team_members").select("user_id").eq("team_id", ch.team_id),
        ]);
        teamName = t?.name ?? null;
        memberIds = (members.data ?? []).map((m) => m.user_id);
      }
    } else {
      const { data: m } = await supabase.from("conversation_members").select("user_id, left_at").eq("conversation_id", conversationId);
      memberIds = (m ?? []).filter((x) => !x.left_at).map((x) => x.user_id);
    }
    setError(null);
    setMeta({
      id: c.id,
      kind: c.kind,
      title: c.title ?? "",
      otherUserId: c.kind === "direct" ? (memberIds.find((id) => id !== me) ?? me) : null,
      memberIds,
      canPost: !!canPost,
      canManage: !!canManage,
      clearedAt: (st as { cleared_at?: string | null } | null)?.cleared_at ?? null,
      channelName,
      channelId: c.kind === "channel" ? (c.channel_id ?? null) : null,
      teamName,
    });
  }, [conversationId, me, setMeta]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch: state is set when the request resolves
    void load();
  }, [load]);
  return { meta, error, reload: load };
}

export type Remembered = {
  messages: Map<string, Message>;
  reactions: Map<string, Reaction[]>;
  attachments: Map<string, Attachment[]>;
  hasMore: boolean;
  after: string;
};

const newestFirst = (a: Message, b: Message) => (a.created_at === b.created_at ? b.id.localeCompare(a.id) : b.created_at.localeCompare(a.created_at));

/** The newest messages last shown for the conversation, to open it at once. */
function recall(conversationId: string, after: string): Remembered | null {
  const r = readCache<Remembered>(messagesKey(conversationId));
  // The chat was deleted since: what's remembered no longer applies.
  if (!r || r.after !== after) return null;
  const sent = Array.from(r.messages.values()).filter((m) => !m.pending && !m.failed).sort(newestFirst);
  const page = sent.slice(0, PAGE);
  return { ...r, messages: new Map(page.map((m) => [m.id, m])), hasMore: r.hasMore || page.length < sent.length };
}

/** The message as it is now, or the same object when nothing changed (so its bubble isn't redrawn). */
function merged(before: Message | undefined, m: Message): Message {
  const next: Message = { ...before, ...m, pending: false, failed: false };
  return before && !before.pending && !before.failed && reuseRows([before], [next], (x) => x.id)[0] === before ? before : next;
}

/** Replaces the lists of these messages, keeping the ones that didn't change. */
function withLists<T extends { message_id: string }>(map: Map<string, T[]>, ids: string[], rows: T[], id: (row: T) => string) {
  const fresh = new Map<string, T[]>(ids.map((x) => [x, []]));
  for (const row of rows) fresh.get(row.message_id)?.push(row);
  let next = map;
  for (const [key, list] of fresh) {
    const before = map.get(key);
    const kept = reuseRows(before, list, id);
    if (kept === before) continue;
    if (next === map) next = new Map(map);
    next.set(key, kept);
  }
  return next;
}

/** Files uploaded at the same time (each one is held in memory while it goes up). */
const PARALLEL_UPLOADS = 3;

/** Messages with live updates, optimistic sending, uploads, edits, deletes and reactions. */
export function useMessages(conversationId: string, me: string, clearedAt: string | null) {
  const after = clearedAt ?? "-infinity";
  const [remembered] = useState(() => recall(conversationId, after));
  const [messages, setMessages] = useState<Map<string, Message>>(() => remembered?.messages ?? new Map());
  const [reactions, setReactions] = useState<Map<string, Reaction[]>>(() => remembered?.reactions ?? new Map());
  const [attachments, setAttachments] = useState<Map<string, Attachment[]>>(() => remembered?.attachments ?? new Map());
  const [status, setStatus] = useState<"loading" | "ready" | "error">(remembered ? "ready" : "loading");
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(remembered?.hasMore ?? false);
  const failed = useRef(new Map<string, SendInput>());
  const ref = useRef(messages);
  const reactionsRef = useRef(reactions);
  useEffect(() => {
    ref.current = messages;
    reactionsRef.current = reactions;
  }, [messages, reactions]);
  useEffect(() => {
    if (status === "ready") writeCache(messagesKey(conversationId), { messages, reactions, attachments, hasMore, after } satisfies Remembered);
  }, [after, attachments, conversationId, hasMore, messages, reactions, status]);

  const hydrate = useCallback(async (ids: string[]) => {
    if (!ids.length) return;
    const [r, a] = await Promise.all([
      supabase.from("message_reactions").select("*").in("message_id", ids),
      supabase.from("attachments").select("*").in("message_id", ids),
    ]);
    if (r.data) setReactions((m) => withLists(m, ids, r.data, (x) => `${x.user_id}:${x.emoji}`));
    if (a.data) setAttachments((m) => withLists(m, ids, a.data, (x) => x.id));
  }, []);

  const add = useCallback((list: Message[]) => {
    setMessages((m) => {
      let next = m;
      for (const x of list) {
        const now = merged(next.get(x.id), x);
        if (now === next.get(x.id)) continue;
        if (next === m) next = new Map(m);
        next.set(x.id, now);
      }
      return next;
    });
  }, []);

  /** What's on screen was remembered from an earlier visit and hasn't been checked with the server yet. */
  const unchecked = useRef(!!remembered);
  const [rememberedIds] = useState(() => new Set(remembered?.messages.keys()));
  const olderWanted = useRef(false);
  const loadOlderRef = useRef<() => Promise<void>>(async () => undefined);

  const loadLatest = useCallback(async () => {
    const { data, error: e } = await loadLatestPage(conversationId);
    if (e) {
      // Messages already on screen stay there (e.g. a refresh while offline).
      if (ref.current.size) return;
      setError(friendlyError(e, "Couldn't load messages."));
      setStatus("error");
      return;
    }
    const visible = (m: Message) => after === "-infinity" || m.created_at > after;
    const page = data ?? [];
    const list = page.filter(visible);
    const full = page.length === PAGE;
    const ids = new Set(list.map((m) => m.id));
    const shown = Array.from(ref.current.values()).filter((m) => !m.pending && !m.failed);
    // Start again from this page (scrolling up then fills in properly) when
    // - it doesn't reach what's on screen, which would leave a gap in between; or
    // - what's on screen was remembered: anything this page doesn't confirm may
    //   have been edited or deleted meanwhile.
    const first = unchecked.current;
    unchecked.current = false;
    const restart = shown.length > 0 && (first || (full && !shown.some((m) => ids.has(m.id))));
    if (restart) {
      const newest = list[0]?.created_at ?? "";
      setMessages((m) => {
        // Kept: on this page, not sent yet, or newer than the page (arrived or sent while it was loading).
        const kept = Array.from(m.values()).filter((x) => ids.has(x.id) || x.pending || x.failed || (!rememberedIds.has(x.id) && x.created_at >= newest));
        return kept.length === m.size ? m : new Map(kept.map((x) => [x.id, x]));
      });
    }
    add(list);
    // Arrived after the page was requested, before this chat's own live connection was up.
    const missed = liveMessages(conversationId).filter((m) => visible(m) && !ids.has(m.id) && !ref.current.has(m.id));
    if (missed.length) add(missed);
    if (restart || shown.every((m) => ids.has(m.id))) setHasMore(full && list.length === page.length);
    setStatus("ready");
    setError(null);
    await hydrate([...ids, ...missed.map((m) => m.id)]);
    if (olderWanted.current) void loadOlderRef.current();
  }, [add, after, conversationId, hydrate, rememberedIds]);

  const loadingOlder = useRef(false);
  const loadOlder = useCallback(async () => {
    // Scrolled up before the first refresh finished: do it right after.
    olderWanted.current = unchecked.current;
    if (unchecked.current || loadingOlder.current || !hasMore) return;
    const oldest = Array.from(ref.current.values()).filter((m) => !m.pending).sort(newestFirst).at(-1);
    if (!oldest) return;
    loadingOlder.current = true;
    const { data, error: e } = await selectMessages((cols) =>
      supabase
        .from("messages")
        .select(cols)
        .eq("conversation_id", conversationId)
        .gt("created_at", after)
        .lt("created_at", oldest.created_at)
        .order("created_at", { ascending: false })
        .limit(PAGE),
    );
    loadingOlder.current = false;
    if (e) return;
    add(data ?? []);
    setHasMore((data ?? []).length === PAGE);
    await hydrate((data ?? []).map((m) => m.id));
  }, [add, after, conversationId, hasMore, hydrate]);
  useEffect(() => {
    loadOlderRef.current = loadOlder;
  }, [loadOlder]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch: state is set when the request resolves
    void loadLatest();
    let lost = false;
    const channel = supabase
      .channel(`m-conv:${conversationId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` }, (p) => {
        const m = { ...(p.new as Message) };
        delete (m as { search?: unknown }).search;
        add([m]);
        setReactions((r) => (r.has(m.id) ? r : new Map(r).set(m.id, [])));
        setAttachments((a) => (a.has(m.id) ? a : new Map(a).set(m.id, [])));
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` }, (p) => {
        const m = p.new as Message;
        setMessages((map) => {
          const prev = map.get(m.id);
          if (!prev) return map;
          const next = { ...prev, body: m.body, mentions: m.mentions, edited_at: m.edited_at, deleted_at: m.deleted_at, deleted_by: m.deleted_by, pinned_at: m.pinned_at ?? null, pinned_by: m.pinned_by ?? null };
          return reuseRows([prev], [next], (x) => x.id)[0] === prev ? map : new Map(map).set(m.id, next);
        });
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "attachments", filter: `conversation_id=eq.${conversationId}` }, (p) => {
        const a = p.new as Attachment;
        setAttachments((map) => {
          const list = map.get(a.message_id) ?? [];
          return list.some((x) => x.id === a.id) ? map : new Map(map).set(a.message_id, [...list, a]);
        });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "message_reactions" }, (p) => {
        const row = (p.eventType === "DELETE" ? p.old : p.new) as Partial<Reaction>;
        if (!row.message_id || !ref.current.has(row.message_id)) return;
        setReactions((map) => {
          const list = map.get(row.message_id!) ?? [];
          const same = (x: Reaction) => x.user_id === row.user_id && x.emoji === row.emoji;
          const next = p.eventType === "DELETE" ? list.filter((x) => !same(x)) : list.some(same) ? list : [...list, row as Reaction];
          return new Map(map).set(row.message_id!, next);
        });
      })
      .subscribe((s) => {
        if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") lost = true;
        if (s === "SUBSCRIBED" && lost) {
          lost = false;
          void loadLatest(); // fill the gap after a reconnect
        }
      });
    // Coming back from the background: catch up.
    const sub = AppState.addEventListener("change", (s) => s === "active" && void loadLatest());
    return () => {
      sub.remove();
      void supabase.removeChannel(channel);
    };
  }, [add, conversationId, loadLatest]);

  const send = useCallback(
    async (input: SendInput): Promise<string> => {
      const id = newId();
      const optimistic: Message = {
        id,
        conversation_id: conversationId,
        sender_id: me,
        kind: "user",
        body: input.body,
        reply_to_id: input.replyToId,
        mentions: input.mentions,
        created_at: new Date().toISOString(),
        edited_at: null,
        deleted_at: null,
        deleted_by: null,
        pinned_at: null,
        pinned_by: null,
        forwarded_from_id: null,
        sticker: input.sticker ?? null,
        pending: true,
      };
      setMessages((m) => new Map(m).set(id, optimistic));
      const uploaded: { path: string; f: LocalFile }[] = [];
      try {
        const upload = async (f: LocalFile) => {
          const path = `${conversationId}/${me}/${newId()}-${safeFileName(f.name)}`;
          try {
            const bytes = await new FsFile(f.uri).arrayBuffer();
            const { error: e } = await supabase.storage.from("attachments").upload(path, bytes, { contentType: f.mimeType, upsert: false });
            return { path, f, e };
          } catch (e) {
            return { path, f, e: e as Error };
          }
        };
        // A few at a time; the message goes out when every one is up.
        for (let i = 0; i < input.files.length; i += PARALLEL_UPLOADS) {
          const results = await Promise.all(input.files.slice(i, i + PARALLEL_UPLOADS).map(upload));
          // On a failure the ones that did go up are removed below.
          for (const { path, f, e } of results) if (!e) uploaded.push({ path, f });
          const bad = results.find((x) => x.e);
          if (bad) throw new Error(`"${bad.f.name}" couldn't be uploaded. ${friendlyError(bad.e, "")}`.trim());
        }
        const row: Record<string, unknown> = { id, conversation_id: conversationId, sender_id: me, body: input.body, reply_to_id: input.replyToId, mentions: input.mentions };
        if (input.sticker) row.sticker = input.sticker;
        const { error: e } = await supabase.from("messages").insert(row as never);
        if (e) throw new Error(friendlyError(e, "Message not sent."));
        if (uploaded.length) {
          const { error: ae } = await supabase.from("attachments").insert(
            uploaded.map(({ path, f }) => ({
              message_id: id,
              conversation_id: conversationId,
              uploader_id: me,
              object_path: path,
              file_name: f.name.slice(0, 255),
              mime_type: f.mimeType,
              size_bytes: f.size,
            })),
          );
          if (ae) throw new Error(friendlyError(ae, "Files couldn't be attached."));
          const { data: rows } = await supabase.from("attachments").select("*").eq("message_id", id);
          setAttachments((m) => new Map(m).set(id, rows ?? []));
        }
        setMessages((m) => (m.has(id) ? new Map(m).set(id, { ...m.get(id)!, pending: false }) : m));
        return id;
      } catch (err) {
        if (uploaded.length) void supabase.storage.from("attachments").remove(uploaded.map((u) => u.path));
        failed.current.set(id, input);
        setMessages((m) => (m.has(id) ? new Map(m).set(id, { ...m.get(id)!, pending: false, failed: true }) : m));
        throw err;
      }
    },
    [conversationId, me],
  );

  const discard = useCallback((id: string) => {
    failed.current.delete(id);
    setMessages((m) => {
      const next = new Map(m);
      next.delete(id);
      return next;
    });
  }, []);

  const retry = useCallback(
    async (id: string) => {
      const input = failed.current.get(id);
      if (!input) return;
      discard(id);
      await send(input);
    },
    [discard, send],
  );

  const edit = useCallback(async (id: string, body: string) => {
    const { error: e } = await supabase.from("messages").update({ body }).eq("id", id);
    if (e) throw new Error(friendlyError(e, "Couldn't edit the message."));
    setMessages((m) => (m.has(id) ? new Map(m).set(id, { ...m.get(id)!, body, edited_at: new Date().toISOString() }) : m));
  }, []);

  const remove = useCallback(async (id: string, appPost = false) => {
    // Posts made by other apps (no sender) are deleted by team owners and admins through an RPC.
    const { error: e } = appPost
      ? await supabase.rpc("delete_app_message", { p_message_id: id })
      : await supabase.from("messages").update({ deleted_at: new Date().toISOString() }).eq("id", id);
    if (e) throw new Error(friendlyError(e, "Couldn't delete the message."));
    setMessages((m) => (m.has(id) ? new Map(m).set(id, { ...m.get(id)!, body: "", deleted_at: new Date().toISOString() }) : m));
  }, []);

  const react = useCallback(
    async (messageId: string, emoji: string) => {
      const list = reactionsRef.current.get(messageId) ?? [];
      const mine = list.find((r) => r.user_id === me && r.emoji === emoji);
      setReactions((m) =>
        new Map(m).set(messageId, mine ? list.filter((r) => r !== mine) : [...list, { message_id: messageId, user_id: me, emoji, created_at: new Date().toISOString() }]),
      );
      const { error: e } = mine
        ? await supabase.from("message_reactions").delete().match({ message_id: messageId, user_id: me, emoji })
        : await supabase.from("message_reactions").insert({ message_id: messageId, user_id: me, emoji });
      if (e) {
        setReactions((m) => new Map(m).set(messageId, list));
        throw new Error(friendlyError(e, "Couldn't update the reaction."));
      }
    },
    [me],
  );

  const pin = useCallback(async (id: string, pinned: boolean) => {
    const { error: e } = await supabase.rpc("pin_message", { p_message_id: id, p_pinned: pinned });
    if (e) throw new Error(/pin_message/.test(e.message) ? "Pinning needs the latest server update." : friendlyError(e));
    setMessages((m) => (m.has(id) ? new Map(m).set(id, { ...m.get(id)!, pinned_at: pinned ? new Date().toISOString() : null }) : m));
  }, []);

  /** Newest first (the list is inverted). */
  const ordered = useMemo(
    () => Array.from(messages.values()).sort(newestFirst),
    [messages],
  );

  return { ordered, messages, reactions, attachments, status, error, hasMore, loadOlder, reload: loadLatest, send, retry, discard, edit, remove, react, pin, supportsUpgrade };
}

/** Typing indicators: the same private broadcast topic as the website. */
export function useTyping(conversationId: string, me: string) {
  const [typing, setTyping] = useState<Record<string, number>>({});
  const channelRef = useRef<RealtimeChannel | null>(null);
  const last = useRef(0);
  useEffect(() => {
    const channel = supabase.channel(`conversation:${conversationId}`, { config: { private: true, broadcast: { self: false } } });
    channel
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        const from = (payload as { userId?: string }).userId;
        if (from && from !== me) setTyping((t) => ({ ...t, [from]: Date.now() }));
      })
      .on("broadcast", { event: "stopped" }, ({ payload }) => {
        const from = (payload as { userId?: string }).userId;
        if (!from) return;
        setTyping((t) => {
          const next = { ...t };
          delete next[from];
          return next;
        });
      })
      .subscribe();
    channelRef.current = channel;
    const sweep = setInterval(() => {
      setTyping((t) => {
        const now = Date.now();
        const kept = Object.entries(t).filter(([, at]) => now - at < 4500);
        return kept.length === Object.keys(t).length ? t : Object.fromEntries(kept);
      });
    }, 1000);
    return () => {
      clearInterval(sweep);
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [conversationId, me]);
  const notifyTyping = useCallback(() => {
    if (Date.now() - last.current < 2500) return;
    last.current = Date.now();
    void channelRef.current?.send({ type: "broadcast", event: "typing", payload: { userId: me } });
  }, [me]);
  const notifyStopped = useCallback(() => {
    last.current = 0;
    void channelRef.current?.send({ type: "broadcast", event: "stopped", payload: { userId: me } });
  }, [me]);
  const typingIds = useMemo(() => Object.keys(typing), [typing]);
  return { typingIds, notifyTyping, notifyStopped };
}
