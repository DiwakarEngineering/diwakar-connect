import { useLocalSearchParams } from "expo-router";
import { useLists } from "@/providers/activity";
import { CallView } from "@/calls/call-view";

export default function CallScreen() {
  const { conversationId, media, title: given } = useLocalSearchParams<{ conversationId: string; media?: string; title?: string }>();
  const { chats } = useLists();
  const title = chats?.find((c) => c.conversation_id === conversationId)?.title ?? (given || "Call");
  return <CallView conversationId={conversationId} media={media === "audio" ? "audio" : "video"} title={title} />;
}
