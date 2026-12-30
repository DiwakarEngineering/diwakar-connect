"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { RpcRow } from "@/lib/database.types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { useActivity, useActivityActions } from "@/components/providers/activity-provider";
import { useSession } from "@/components/providers/session-provider";
import { reuseRows, useCachedState } from "@/lib/session-cache";

export type ChannelRow = RpcRow<"list_my_channels"> & {
  /** My own settings for this channel (Channel notifications, Pin, Hide). */
  is_muted?: boolean;
  is_pinned?: boolean;
  hidden?: boolean;
  /** Archived in my own list (not for everyone, that is channel_archived). */
  mine_archived?: boolean;
};
export type TeamRow = RpcRow<"list_teams">;
type ChannelPref = { conversation_id: string; is_muted: boolean; is_pinned: boolean; hidden_at?: string | null; archived_at?: string | null };
const NO_PREFS: ChannelPref[] = [];
const NO_TEAMS: string[] = [];

/** Channels in teams the user belongs to, grouped by team, with unread counts. */
export function useMyChannels() {
  // The channels come from the app-wide activity data (kept live there).
  const { chats, channels, listError, version } = useActivity();
  const { reload: reloadActivity } = useActivityActions();
  const { session, isAdmin } = useSession();
  const me = session.userId;
  const [prefs, setPrefs] = useCachedState<ChannelPref[]>("channel-prefs", NO_PREFS);
  const [owned, setOwned] = useCachedState<string[]>("owned-teams", NO_TEAMS);
  const teamKey = Array.from(new Set((channels ?? []).map((c) => c.team_id))).sort().join(",");

  // The option is shown once the database knows it (20261230000100_archive_chats.sql).
  const canArchive = chats?.[0]?.is_archived !== undefined;

  // My per-channel settings: every column, as hidden_at and archived_at came with later updates.
  const loadPrefs = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const { data } = await supabase.from("conversation_user_state").select("*").eq("user_id", me);
    // Only rows with something set; most have none.
    if (data) setPrefs((prev) => reuseRows(prev, data.filter((p) => p.is_muted || p.is_pinned || p.hidden_at || p.archived_at).map(({ conversation_id, is_muted, is_pinned, hidden_at, archived_at }) => ({ conversation_id, is_muted, is_pinned, hidden_at, archived_at })), (p) => p.conversation_id));
  }, [me, setPrefs]);
  useEffect(() => {
    void loadPrefs();
  }, [loadPrefs, version]);

  // Which teams I can manage (owner or admin): Manage / Rename channel. One request for all teams.
  useEffect(() => {
    if (isAdmin || !teamKey) return;
    void getSupabaseBrowserClient()
      .from("team_members")
      .select("team_id")
      .eq("user_id", me)
      .eq("role", "owner")
      .then(({ data }) => data && setOwned(data.map((t) => t.team_id)));
  }, [isAdmin, me, setOwned, teamKey]);

  const rows = useMemo<ChannelRow[] | null>(() => {
    if (!channels) return null;
    const byConv = new Map(prefs.map((p) => [p.conversation_id, p]));
    return channels.map((r) => {
      const p = byConv.get(r.conversation_id);
      return { ...r, is_muted: !!p?.is_muted, is_pinned: !!p?.is_pinned, hidden: !!p?.hidden_at, mine_archived: !!p?.archived_at };
    });
  }, [channels, prefs]);
  const manageable = useMemo(() => new Set(isAdmin ? teamKey.split(",") : owned), [isAdmin, owned, teamKey]);
  const reload = useCallback(async () => {
    await Promise.all([reloadActivity(), loadPrefs()]);
  }, [loadPrefs, reloadActivity]);

  return { rows, manageable, canArchive, error: channels === null ? listError : null, reload };
}

export function useTeamsDirectory() {
  const [rows, setRows] = useCachedState<TeamRow[] | null>("teams-directory", null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error: loadError } = await getSupabaseBrowserClient().rpc("list_teams");
    if (loadError) {
      setError(friendlyError(loadError, "Couldn't load teams."));
      return;
    }
    setError(null);
    setRows(data ?? []);
  }, [setRows]);
  useEffect(() => {
    void load();
  }, [load]);
  return { rows, error, reload: load };
}

export function groupByTeam(rows: ChannelRow[]) {
  const teams = new Map<string, { teamId: string; teamName: string; archived: boolean; channels: ChannelRow[] }>();
  for (const r of rows) {
    const t = teams.get(r.team_id) ?? { teamId: r.team_id, teamName: r.team_name, archived: r.team_archived, channels: [] };
    t.channels.push(r);
    teams.set(r.team_id, t);
  }
  return Array.from(teams.values());
}
