import { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { Bell, BellOff, Eye, EyeOff, Hash, Info, Link, Lock, Pin, PinOff, Settings, Users } from "lucide-react-native";
import type { RpcRow } from "@/lib/database.types";
import { friendlyError, supabase } from "@/lib/supabase";
import { useActivity } from "@/providers/activity";
import { CountBadge, EmptyState, Loading } from "@/components/ui";
import { ActionSheet, type SheetAction } from "@/components/action-sheet";
import { config } from "@/lib/config";
import { colors } from "@/theme";

type Channel = RpcRow<"list_my_channels"> & { is_muted?: boolean; is_pinned?: boolean; hidden?: boolean };

/** My teams and their channels (department and project teams), with unread counts. */
export default function Teams() {
  const { messageTick } = useActivity();
  const [rows, setRows] = useState<Channel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [menu, setMenu] = useState<Channel | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [manageable, setManageable] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc("list_my_channels");
    if (e) return setError(friendlyError(e, "Couldn't load your teams."));
    setError(null);
    const list = (data ?? []).filter((c) => !c.channel_archived && !c.team_archived);
    // My own settings per channel: muted, pinned, hidden (hidden needs the latest database update).
    const ids = list.map((c) => c.conversation_id);
    let prefs: { conversation_id: string; is_muted: boolean; is_pinned: boolean; hidden_at?: string | null }[] = [];
    if (ids.length) {
      const withHidden = await supabase.from("conversation_user_state").select("conversation_id, is_muted, is_pinned, hidden_at").in("conversation_id", ids);
      prefs = withHidden.error ? ((await supabase.from("conversation_user_state").select("conversation_id, is_muted, is_pinned").in("conversation_id", ids)).data ?? []) : (withHidden.data ?? []);
    }
    const byId = new Map(prefs.map((p) => [p.conversation_id, p]));
    // Teams I own or administer get "Manage channel" (same as the website).
    const teamIds = Array.from(new Set(list.map((c) => c.team_id)));
    void Promise.all(teamIds.map(async (t) => [t, !!(await supabase.rpc("can_manage_team", { p_team: t })).data] as const)).then((checks) =>
      setManageable(new Set(checks.filter(([, ok]) => ok).map(([t]) => t))),
    );
    setRows(list.map((c) => ({ ...c, is_muted: byId.get(c.conversation_id)?.is_muted ?? false, is_pinned: byId.get(c.conversation_id)?.is_pinned ?? false, hidden: !!byId.get(c.conversation_id)?.hidden_at })));
  }, []);

  async function setPref(c: Channel, patch: { p_is_muted?: boolean; p_is_pinned?: boolean }) {
    const { error: e } = await supabase.rpc("set_conversation_preferences", { p_conversation_id: c.conversation_id, ...patch });
    if (e) return Alert.alert("Couldn't save", friendlyError(e));
    await load();
  }

  async function setHidden(c: Channel, hidden: boolean) {
    const { error: e } = await supabase.rpc("hide_conversation", { p_conversation_id: c.conversation_id, p_hidden: hidden });
    if (e) return Alert.alert(hidden ? "Couldn't hide the channel" : "Couldn't show the channel", /main channel/i.test(e.message) ? "A team's main channel can't be hidden." : friendlyError(e));
    await load();
  }

  const actionsFor = (c: Channel): SheetAction[] => {
    const list: SheetAction[] = [
      c.is_muted
        ? { label: "Turn on notifications", icon: <Bell size={20} color={colors.ink600} />, onPress: () => void setPref(c, { p_is_muted: false }) }
        : { label: "Mute notifications", icon: <BellOff size={20} color={colors.ink600} />, onPress: () => void setPref(c, { p_is_muted: true }) },
      c.is_pinned
        ? { label: "Unpin", icon: <PinOff size={20} color={colors.ink600} />, onPress: () => void setPref(c, { p_is_pinned: false }) }
        : { label: "Pin", icon: <Pin size={20} color={colors.ink600} />, onPress: () => void setPref(c, { p_is_pinned: true }) },
    ];
    if (!c.is_general)
      list.push(
        c.hidden
          ? { label: "Show", icon: <Eye size={20} color={colors.ink600} />, onPress: () => void setHidden(c, false) }
          : { label: "Hide", icon: <EyeOff size={20} color={colors.ink600} />, onPress: () => void setHidden(c, true) },
      );
    list.push(
      manageable.has(c.team_id)
        ? { label: "Manage channel", icon: <Settings size={20} color={colors.ink600} />, onPress: () => router.push({ pathname: "/manage-channel/[id]", params: { id: c.channel_id } }) }
        : { label: "Channel info", icon: <Info size={20} color={colors.ink600} />, onPress: () => router.push({ pathname: "/manage-channel/[id]", params: { id: c.channel_id } }) },
    );
    if (config.siteUrl)
      list.push({
        label: "Get link to channel",
        icon: <Link size={20} color={colors.ink600} />,
        onPress: () => void Clipboard.setStringAsync(`${config.siteUrl}/teams/${c.team_id}/${c.channel_id}`).then(() => Alert.alert("Link copied")),
      });
    return list;
  };

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch: state is set when the request resolves
    if (messageTick) void load();
  }, [load, messageTick]);

  if (error && !rows) return <EmptyState title="Couldn't load teams" description={error} />;
  if (!rows) return <Loading />;

  const hiddenCount = rows.filter((c) => c.hidden).length;
  const byTeam = new Map<string, { title: string; data: Channel[] }>();
  for (const c of rows) {
    if (c.hidden && !showHidden) continue;
    const t = byTeam.get(c.team_id) ?? { title: c.team_name, data: [] };
    t.data.push(c);
    byTeam.set(c.team_id, t);
  }
  const sections = Array.from(byTeam.values())
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((t) => ({ ...t, data: t.data.sort((a, b) => Number(!!b.is_pinned) - Number(!!a.is_pinned) || Number(b.is_general) - Number(a.is_general) || a.channel_name.localeCompare(b.channel_name)) }));

  return (
    <>
    <SectionList
      style={{ backgroundColor: colors.white }}
      sections={sections}
      keyExtractor={(c) => c.channel_id}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={colors.brand600}
          colors={[colors.brand600]}
          onRefresh={async () => {
            setRefreshing(true);
            await load();
            setRefreshing(false);
          }}
        />
      }
      ListEmptyComponent={<EmptyState icon={<Users color={colors.brand600} size={24} />} title="No teams yet" description="You'll see your department and project teams here once you're added. Teams are created on the website." />}
      contentContainerStyle={sections.length === 0 ? { flexGrow: 1 } : { paddingBottom: 24 }}
      ListFooterComponent={
        hiddenCount ? (
          <Pressable accessibilityRole="button" onPress={() => setShowHidden((v) => !v)} style={st.hiddenToggle}>
            {showHidden ? <EyeOff size={16} color={colors.ink500} /> : <Eye size={16} color={colors.ink500} />}
            <Text style={st.hiddenText}>{showHidden ? "Hide hidden channels" : `Hidden channels (${hiddenCount})`}</Text>
          </Pressable>
        ) : undefined
      }
      renderSectionHeader={({ section }) => (
        <View style={st.section}>
          <View style={st.teamIcon}>
            <Text style={st.teamLetter}>{section.title.slice(0, 1).toUpperCase()}</Text>
          </View>
          <Text style={st.sectionTitle}>{section.title}</Text>
        </View>
      )}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push({ pathname: "/chat/[id]", params: { id: item.conversation_id } })}
          onLongPress={() => setMenu(item)}
          delayLongPress={300}
          accessibilityHint="Long-press for channel options"
          style={({ pressed }) => [st.row, pressed && { backgroundColor: colors.canvas }, item.hidden && { opacity: 0.55 }]}
        >
          {item.channel_visibility === "private" ? <Lock size={18} color={colors.ink500} /> : <Hash size={18} color={colors.ink500} />}
          <Text style={[st.name, item.unread_count > 0 && { fontWeight: "700", color: colors.ink900 }]} numberOfLines={1}>
            {item.channel_name}
          </Text>
          {item.is_pinned ? <Pin size={14} color={colors.ink400} accessibilityLabel="Pinned" /> : null}
          {item.is_muted ? <BellOff size={14} color={colors.ink400} accessibilityLabel="Muted" /> : null}
          <CountBadge count={item.unread_count} />
        </Pressable>
      )}
    />
    <ActionSheet visible={!!menu} title={menu ? `# ${menu.channel_name}` : undefined} onClose={() => setMenu(null)} actions={menu ? actionsFor(menu) : []} />
    </>
  );
}

const st = StyleSheet.create({
  section: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6, backgroundColor: colors.white },
  teamIcon: { width: 30, height: 30, borderRadius: 9, backgroundColor: colors.brand50, alignItems: "center", justifyContent: "center" },
  teamLetter: { fontWeight: "700", color: colors.brand700 },
  sectionTitle: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, paddingLeft: 56, paddingRight: 16 },
  name: { flex: 1, fontSize: 15, color: colors.ink700 },
  hiddenToggle: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 14, marginTop: 8 },
  hiddenText: { fontSize: 14, fontWeight: "600", color: colors.ink500 },
});
