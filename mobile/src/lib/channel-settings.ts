import { writeCache, readCache } from "./session-cache";
import { supabase } from "./supabase";

export type ChannelPrefs = { conversation_id: string; is_muted: boolean; is_pinned: boolean; hidden_at?: string | null };

/** My own settings per channel (muted, pinned, hidden) and the teams I own. */
export async function loadChannelSettings(userId: string): Promise<{ prefs: ChannelPrefs[] | null; owned: string[] | null }> {
  const mine = (columns: string) => supabase.from("conversation_user_state").select(columns as "*").eq("user_id", userId);
  const [state, teams] = await Promise.all([
    // Hidden needs a later database update.
    mine("conversation_id, is_muted, is_pinned, hidden_at").then((r) => (r.error?.code === "42703" ? mine("conversation_id, is_muted, is_pinned") : r)),
    supabase.from("team_members").select("team_id").eq("user_id", userId).eq("role", "owner"),
  ]);
  return { prefs: state.data, owned: teams.data ? teams.data.map((t) => t.team_id) : null };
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
