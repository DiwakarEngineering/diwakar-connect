"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Tables } from "@/lib/database.types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useCachedState } from "@/lib/session-cache";

export type Poll = Tables<"polls">;
export type PollOption = Tables<"poll_options"> & { votes: number; mine: boolean; voterIds: string[] | null };
export type PollView = Poll & { options: PollOption[]; closed: boolean };

const NONE: PollView[] = [];

/** The polls of one conversation with live results (cards in the chat). */
export function useConversationPolls(conversationId: string) {
  const [items, setItems] = useCachedState<PollView[]>(`polls:${conversationId}`, NONE);
  const [available, setAvailable] = useState(true);

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const { data: polls, error } = await supabase
      .from("polls")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(300);
    if (error) {
      // Before the polls database update is applied the table doesn't exist.
      if (/polls|does not exist|schema cache/i.test(error.message)) setAvailable(false);
      return;
    }
    const ids = (polls ?? []).map((p) => p.id);
    const [{ data: options }, { data: results }] = ids.length
      ? await Promise.all([
          supabase.from("poll_options").select("*").in("poll_id", ids).order("position"),
          supabase.rpc("poll_results", { p_poll_ids: ids }),
        ])
      : [{ data: [] as Tables<"poll_options">[] }, { data: [] as { option_id: string; votes: number; mine: boolean; voter_ids: string[] | null }[] }];
    const res = new Map((results ?? []).map((r) => [r.option_id, r]));
    const now = Date.now();
    setItems(
      (polls ?? []).map((p) => ({
        ...p,
        closed: !!p.closed_at || (!!p.closes_at && new Date(p.closes_at).getTime() <= now),
        options: (options ?? [])
          .filter((o) => o.poll_id === p.id)
          .map((o) => ({ ...o, votes: res.get(o.id)?.votes ?? 0, mine: res.get(o.id)?.mine ?? false, voterIds: res.get(o.id)?.voter_ids ?? null })),
      })),
    );
    setAvailable(true);
  }, [conversationId, setItems]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const supabase = getSupabaseBrowserClient();
    // Every vote touches the poll row, so this one subscription keeps results live.
    const channel = supabase
      .channel(`polls:${conversationId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "polls", filter: `conversation_id=eq.${conversationId}` }, () => void load())
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [conversationId, load]);

  const byMessage = useMemo(() => new Map(items.filter((i) => i.message_id).map((i) => [i.message_id!, i])), [items]);
  return useMemo(() => ({ byMessage, available, reload: load }), [available, byMessage, load]);
}
