"use client";

import { useMemo } from "react";
import { useActivity } from "@/components/providers/activity-provider";

/** conversation_id -> /teams/<team>/<channel> for channel conversations the user can see. */
export function useChannelHrefs() {
  const { channels } = useActivity();
  return useMemo(() => new Map((channels ?? []).map((c) => [c.conversation_id, `/teams/${c.team_id}/${c.channel_id}`])), [channels]);
}
