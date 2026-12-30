"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { useSession } from "@/components/providers/session-provider";
import { usePeopleById } from "@/components/providers/people-provider";
import type { Tables } from "@/lib/database.types";
import { readCache, writeCache } from "@/lib/session-cache";
import { loadOverview, metaKey } from "./conversation-cache";
import type { ConversationMeta } from "./types";

/** What get_conversation_overview returns. */
type Overview = {
  conversation: Tables<"conversations">;
  can_post: boolean | null;
  user_state: { is_pinned: boolean; is_muted: boolean; is_favorite: boolean; cleared_at: string | null } | null;
  is_archived?: boolean;
  channel: Tables<"channels"> | null;
  team: { id: string; name: string; archived_at: string | null } | null;
  can_manage_team: boolean | null;
  members: { user_id: string; role: string | null; left_at: string | null }[];
};

/** PostgREST / Postgres "no such function": the migration isn't applied yet. */
function isMissingFunction(error: { code?: string }) {
  return error.code === "PGRST202" || error.code === "42883";
}

const NO_IDS: string[] = [];

type State =
  | { status: "loading" }
  | { status: "not-found" }
  | { status: "error"; message: string }
  | { status: "ready"; meta: ConversationMeta };

/** Loads everything the conversation header, composer and member list need. */
export function useConversationMeta(conversationId: string) {
  const { session } = useSession();
  // A chat this tab opened before shows at once; the details are refreshed behind it.
  const [state, setStateRaw] = useState<State>(() => {
    const meta = readCache<ConversationMeta>(metaKey(conversationId));
    return meta ? { status: "ready", meta } : { status: "loading" };
  });
  const setState = useCallback((next: State) => {
    setStateRaw((prev) => {
      // A failed refresh doesn't take away a chat that is on screen.
      if (next.status === "error" && prev.status === "ready") return prev;
      // Nothing changed: keep the same object, so nothing is redrawn.
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  }, []);
  useEffect(() => {
    if (state.status === "ready") writeCache(metaKey(conversationId), state.meta);
    else if (state.status === "not-found") writeCache(metaKey(conversationId), undefined);
  }, [conversationId, state]);

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    // One request (needs the 20261218000100_speed migration); the step-by-step
    // queries below are kept for a database that doesn't have it yet.
    const overview = await loadOverview(conversationId);
    if (!overview.error) {
      const o = overview.data as Overview | null;
      if (!o || (o.conversation.kind === "channel" && !o.channel)) return setState({ status: "not-found" });
      const current = o.members.filter((m) => !m.left_at);
      const memberIds = current.map((m) => m.user_id);
      const conversation = o.conversation;
      setState({
        status: "ready",
        meta: {
          id: conversation.id,
          kind: conversation.kind,
          title: "",
          otherUserId:
            conversation.kind === "direct" ? (memberIds.find((id) => id !== session.userId) ?? session.userId) : null,
          memberIds,
          canPost: !!o.can_post,
          canManage:
            conversation.kind === "channel"
              ? !!o.can_manage_team
              : current.some((m) => m.user_id === session.userId && m.role === "owner"),
          isPinned: o.user_state?.is_pinned ?? false,
          isMuted: o.user_state?.is_muted ?? false,
          isFavorite: o.user_state?.is_favorite ?? false,
          clearedAt: o.user_state?.cleared_at ?? null,
          channel: o.channel,
          team: o.team,
          groupTitle: conversation.title,
          isArchived: o.is_archived,
          createdAt: conversation.created_at,
          createdBy: conversation.created_by,
        },
      });
      return;
    }
    if (!isMissingFunction(overview.error)) return setState({ status: "error", message: friendlyError(overview.error) });

    const { data: conversation, error } = await supabase
      .from("conversations")
      .select("*")
      .eq("id", conversationId)
      .maybeSingle();
    if (error) return setState({ status: "error", message: friendlyError(error) });
    if (!conversation) return setState({ status: "not-found" });

    const [{ data: canPost }, { data: userState }] = await Promise.all([
      supabase.rpc("can_post_to_conversation", { p_conversation: conversationId }),
      supabase
        .from("conversation_user_state")
        .select("is_pinned, is_muted, is_favorite, cleared_at")
        .eq("conversation_id", conversationId)
        .eq("user_id", session.userId)
        .maybeSingle(),
    ]);

    let memberIds: string[] = [];
    let canManage = false;
    let channel: ConversationMeta["channel"] = null;
    let team: ConversationMeta["team"] = null;

    if (conversation.kind === "channel" && conversation.channel_id) {
      const { data: ch } = await supabase.from("channels").select("*").eq("id", conversation.channel_id).maybeSingle();
      if (!ch) return setState({ status: "not-found" });
      channel = ch;
      const [{ data: t }, { data: manage }, members] = await Promise.all([
        supabase.from("teams").select("id, name, archived_at").eq("id", ch.team_id).maybeSingle(),
        supabase.rpc("can_manage_team", { p_team: ch.team_id }),
        ch.visibility === "private"
          ? supabase.from("channel_members").select("user_id").eq("channel_id", ch.id)
          : supabase.from("team_members").select("user_id").eq("team_id", ch.team_id),
      ]);
      team = t ?? null;
      canManage = !!manage;
      memberIds = (members.data ?? []).map((m) => m.user_id);
    } else {
      const { data: members } = await supabase
        .from("conversation_members")
        .select("user_id, role, left_at")
        .eq("conversation_id", conversationId);
      const current = (members ?? []).filter((m) => !m.left_at);
      memberIds = current.map((m) => m.user_id);
      canManage = current.some((m) => m.user_id === session.userId && m.role === "owner");
    }

    const otherUserId =
      conversation.kind === "direct" ? (memberIds.find((id) => id !== session.userId) ?? session.userId) : null;

    setState({
      status: "ready",
      meta: {
        id: conversation.id,
        kind: conversation.kind,
        title: "",
        otherUserId,
        memberIds,
        canPost: !!canPost,
        canManage,
        isPinned: userState?.is_pinned ?? false,
        isMuted: userState?.is_muted ?? false,
        isFavorite: userState?.is_favorite ?? false,
        clearedAt: userState?.cleared_at ?? null,
        channel,
        team,
        groupTitle: conversation.title,
        createdAt: conversation.created_at,
        createdBy: conversation.created_by,
      },
    });
  }, [conversationId, session.userId, setState]);

  useEffect(() => {
    void load();
  }, [load]);

  const memberIds = state.status === "ready" ? state.meta.memberIds : NO_IDS;
  const people = usePeopleById(memberIds);

  // Titles depend on cached names, so compute them here rather than in load().
  const resolved = useMemo<State>(() => {
    if (state.status !== "ready") return state;
    const m = state.meta;
    let title = m.groupTitle ?? "";
    if (m.kind === "channel") title = m.channel?.name ?? "Channel";
    else if (m.kind === "direct") {
      const other = m.otherUserId ? people.get(m.otherUserId) : undefined;
      title = other ? (m.otherUserId === session.userId ? `${other.display_name} (you)` : other.display_name) : "Chat";
    } else if (!title) {
      const names = m.memberIds
        .filter((id) => id !== session.userId)
        .map((id) => people.get(id)?.display_name)
        .filter(Boolean)
        .slice(0, 3);
      title = names.length ? names.join(", ") : "Group chat";
    }
    return { status: "ready", meta: { ...m, title } };
  }, [people, session.userId, state]);

  const patch = useCallback((update: Partial<ConversationMeta>) => {
    setStateRaw((s) => (s.status === "ready" ? { status: "ready", meta: { ...s.meta, ...update } } : s));
  }, []);

  return { state: resolved, reload: load, patch };
}
