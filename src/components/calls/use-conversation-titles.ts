"use client";

import { useMemo } from "react";
import { useActivity } from "@/components/providers/activity-provider";

export type ConversationLabel = { title: string; href: string; kind: "direct" | "group" | "channel" };

/** Titles and links for every conversation the user can see (chats and channels). */
export function useConversationTitles() {
  const { chats, channels } = useActivity();
  return useMemo(() => {
    const map = new Map<string, ConversationLabel>();
    for (const c of chats ?? []) map.set(c.conversation_id, { title: c.title, href: `/chat/${c.conversation_id}`, kind: c.kind });
    for (const c of channels ?? []) {
      map.set(c.conversation_id, {
        title: `#${c.channel_name} · ${c.team_name}`,
        href: `/teams/${c.team_id}/${c.channel_id}`,
        kind: "channel",
      });
    }
    return map;
  }, [channels, chats]);
}
