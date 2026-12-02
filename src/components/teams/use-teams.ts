"use client";

import { useCallback, useEffect, useState } from "react";
import type { RpcRow } from "@/lib/database.types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { useActivity } from "@/components/providers/activity-provider";

export type ChannelRow = RpcRow<"list_my_channels"> & {
  /** My own settings for this channel (Channel notifications, Pin, Hide). */
  is_muted?: boolean;
  is_pinned?: boolean;
  hidden?: boolean;
};
export type TeamRow = RpcRow<"list_teams">;

/** Channels in teams the user belongs to, grouped by team, with unread counts. */
export function useMyChannels() {
  // version changes when something else refreshes activity (e.g. a channel was created or renamed).
  const { messageTick, version } = useActivity();
  const [rows, setRows] = useState<ChannelRow[] | null>(null);
  const [manageable, setManageable] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const { data, error: loadError } = await supabase.rpc("list_my_channels");
    if (loadError) {
      setError(friendlyError(loadError, "Couldn't load your teams."));
      return;
    }
    const list = data ?? [];
    // My per-channel settings; hidden_at needs the chat-options database update.
    const ids = list.map((r) => r.conversation_id);
    let prefs: { conversation_id: string; is_muted: boolean; is_pinned: boolean; hidden_at?: string | null }[] = [];
    if (ids.length) {
      const withHidden = await supabase.from("conversation_user_state").select("conversation_id, is_muted, is_pinned, hidden_at").in("conversation_id", ids);
      if (!withHidden.error) prefs = withHidden.data ?? [];
      else prefs = (await supabase.from("conversation_user_state").select("conversation_id, is_muted, is_pinned").in("conversation_id", ids)).data ?? [];
    }
    const byConv = new Map(prefs.map((p) => [p.conversation_id, p]));
    setRows(
      list.map((r) => {
        const p = byConv.get(r.conversation_id);
        return { ...r, is_muted: !!p?.is_muted, is_pinned: !!p?.is_pinned, hidden: !!p?.hidden_at };
      }),
    );
    // Which teams I can manage (owner or admin): Manage / Rename channel.
    const teamIds = Array.from(new Set(list.map((r) => r.team_id)));
    const checks = await Promise.all(teamIds.map(async (t) => [t, !!(await supabase.rpc("can_manage_team", { p_team: t })).data] as const));
    setManageable(new Set(checks.filter(([, ok]) => ok).map(([t]) => t)));
    setError(null);
  }, []);

  useEffect(() => {
    void load();
  }, [load, messageTick, version]);

  return { rows, manageable, error, reload: load };
}

export function useTeamsDirectory() {
  const [rows, setRows] = useState<TeamRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error: loadError } = await getSupabaseBrowserClient().rpc("list_teams");
    if (loadError) {
      setError(friendlyError(loadError, "Couldn't load teams."));
      return;
    }
    setError(null);
    setRows(data ?? []);
  }, []);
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
