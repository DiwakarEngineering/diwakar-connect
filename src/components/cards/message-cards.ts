"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { TableCard } from "@/lib/validation";

export type MessageCard = { message_id: string; source: string; payload: TableCard };

/** Table cards posted into a conversation by other apps (incoming webhooks), live. */
export function useMessageCards(conversationId: string) {
  const [items, setItems] = useState<MessageCard[]>([]);

  const load = useCallback(async () => {
    const { data, error } = await getSupabaseBrowserClient()
      .from("message_cards")
      .select("message_id, source, payload")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(200);
    // Before the webhooks database update is applied the table doesn't exist: show plain messages.
    if (error) return;
    setItems((data ?? []).filter((c) => (c.payload as { type?: string } | null)?.type === "table") as unknown as MessageCard[]);
  }, [conversationId]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const supabase = getSupabaseBrowserClient();
    const channel = supabase
      .channel(`cards:${conversationId}`)
      // INSERT for new cards, UPDATE when an app refreshes its card in place (e.g. the daily report).
      .on("postgres_changes", { event: "*", schema: "public", table: "message_cards", filter: `conversation_id=eq.${conversationId}` }, () => void load())
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [conversationId, load]);

  const byMessage = useMemo(() => new Map(items.map((c) => [c.message_id, c])), [items]);
  return { byMessage, reload: load };
}
