import { Alert } from "react-native";
import { router } from "expo-router";
import type { RpcRow } from "./database.types";
import { prepareConversation } from "@/chat/conversation-cache";
import { readCache } from "./session-cache";
import { friendlyError, supabase } from "./supabase";

/** Opens a conversation; it starts loading at the tap, while the screen slides in. */
export function openChat(conversationId: string) {
  prepareConversation(conversationId);
  router.push({ pathname: "/chat/[id]", params: { id: conversationId } });
}

/** The direct chat with a colleague if it is already in my chat list. */
export function knownDirectChat(otherUserId: string): string | null {
  const chats = readCache<RpcRow<"list_my_conversations">[] | null>("chats");
  return chats?.find((c) => c.kind === "direct" && c.other_user_id === otherUserId)?.conversation_id ?? null;
}

/** Opens the direct chat with a colleague (reusing it if it already exists). */
export async function openDirectChat(otherUserId: string) {
  const known = knownDirectChat(otherUserId);
  if (known) return openChat(known);
  const { data, error } = await supabase.rpc("get_or_create_direct_conversation", { p_other_user: otherUserId });
  if (error || !data) {
    Alert.alert("Couldn't open the chat", friendlyError(error));
    return;
  }
  openChat(data);
}
