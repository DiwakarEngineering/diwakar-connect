import { writeCache, readCache } from "./session-cache";
import { supabase } from "./supabase";

export type ChannelPrefs = { conversation_id: string; is_muted: boolean; is_pinned: boolean; hidden_at?: string | null; archived_at?: string | null };

/** My own settings per channel (muted, pinned, hidden, archived) and the teams I own. */
export async function loadChannelSettings(userId: string): Promise<{ prefs: ChannelPrefs[] | null; owned: string[] | null }> {
  const [state, teams] = await Promise.all([
    // Every column: hidden_at and archived_at came with later database updates.
    supabase.from("conversation_user_state").select("*").eq("user_id", userId),
    supabase.from("team_members").select("team_id").eq("user_id", userId).eq("role", "owner"),
  ]);
  const prefs = state.data?.map(({ conversation_id, is_muted, is_pinned, hidden_at, archived_at }) => ({ conversation_id, is_muted, is_pinned, hidden_at, archived_at })) ?? null;
  return { prefs, owned: teams.data ? teams.data.map((t) => t.team_id) : null };
}

/** First time on this phone: have them ready before Teams is opened. */
export async function prepareChannelSettings(userId: string) {
  if (readCache("channel-prefs")) return;
  const { prefs, owned } = await loadChannelSettings(userId);
  // Teams was opened meanwhile and loaded them itself, or someone else signed in.
  if (readCache("channel-prefs") || !prefs) return;
  if (readCache<{ userId: string }>("session")?.userId !== userId) return;
  writeCache("channel-prefs", prefs);
  if (owned) writeCache("managed-teams", owned);
}
