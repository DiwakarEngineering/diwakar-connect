"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Lock } from "lucide-react";
import { ConversationView } from "@/components/conversation/conversation-view";
import { conversationOfChannel, noteChannel } from "@/components/conversation/conversation-cache";
import { EmptyState, LoadingState } from "@/components/ui/states";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isUuid } from "@/lib/ids";

/** Resolves a channel to its conversation, then renders the shared conversation view. Give it key={channelId}. */
export function ChannelView({ teamId, channelId }: { teamId: string; channelId: string }) {
  // Usually known already from the channel list, which saves a request.
  const [conversationId, setConversationId] = useState<string | null | undefined>(() =>
    isUuid(channelId) ? conversationOfChannel(channelId) : null,
  );

  useEffect(() => {
    if (conversationId !== undefined) return;
    let alive = true;
    void getSupabaseBrowserClient()
      .from("conversations")
      .select("id")
      .eq("channel_id", channelId)
      .maybeSingle()
      .then(({ data }) => {
        if (data) noteChannel(channelId, data.id);
        if (alive) setConversationId(data?.id ?? null);
      });
    return () => {
      alive = false;
    };
  }, [channelId, conversationId]);

  if (conversationId === undefined) return <LoadingState label="Opening channel" className="h-full" />;
  if (conversationId === null) {
    return (
      <EmptyState
        icon={<Lock className="h-5 w-5" aria-hidden="true" />}
        title="You can't see this channel"
        description="Join the team, or ask a team owner to add you to this private channel."
        action={
          <Link href={`/teams/${teamId}`} className="text-sm font-medium text-brand-700 hover:underline">
            Go to team
          </Link>
        }
        className="h-full"
      />
    );
  }
  return <ConversationView conversationId={conversationId} backHref={`/teams/${teamId}`} />;
}
