"use client";

import { useParams } from "next/navigation";
import { ChannelView } from "@/components/teams/channel-view";

/** Normally shown by the teams layout (see there); kept so the address works on its own. */
export default function ChannelPage() {
  const { teamId, channelId } = useParams<{ teamId: string; channelId: string }>();
  return <ChannelView key={channelId} teamId={teamId} channelId={channelId} />;
}
