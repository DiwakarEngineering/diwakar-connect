import { memo, useCallback, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { Bell, BellOff, Eye, EyeOff, Hash, Info, Link, Lock, Pin, PinOff, Settings, Users } from "lucide-react-native";
import { loadChannelSettings, type ChannelPrefs } from "@/lib/channel-settings";
import { openChat } from "@/lib/open-chat";
import { reuseRows, useCachedState } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import { useActivityActions, useLists, type ChannelRow } from "@/providers/activity";
import { useSession } from "@/providers/session";
import { CountBadge, EmptyState, Loading } from "@/components/ui";
import { ActionSheet, type SheetAction } from "@/components/action-sheet";
import { config } from "@/lib/config";
import { colors } from "@/theme";

type Channel = ChannelRow & { is_muted: boolean; is_pinned: boolean; hidden: boolean };
const NONE: string[] = [];

/** My teams and their channels (department and project teams), with unread counts. */
export default function Teams() {
  const { userId, isAdmin } = useSession();
  const { channels, listError } = useLists();
  const { reload, refresh } = useActivityActions();
  // My own settings per channel: muted, pinned, hidden (hidden needs the latest database update).
  const [prefs, setPrefs] = useCachedState<ChannelPrefs[] | null>("channel-prefs", null);
  // Teams I own get "Manage channel"; administrators get it everywhere (same as the website).
  const [owned, setOwned] = useCachedState<string[]>("managed-teams", NONE);
  const [refreshing, setRefreshing] = useState(false);
  const [menu, setMenu] = useState<Channel | null>(null);
  const [showHidden, setShowHidden] = useState(false);

  const loadMine = useCallback(async () => {
    const mine = await loadChannelSettings(userId);
    // Never leave the channels waiting for these settings.
    setPrefs((prev) => (mine.prefs ? reuseRows(prev, mine.prefs, (p) => p.conversation_id) : (prev ?? [])));
    if (mine.owned) setOwned(mine.owned);
  }, [setOwned, setPrefs, userId]);

  const rows = useMemo<Channel[] | null>(() => {
    if (!channels || !prefs) return null;
    const byId = new Map(prefs.map((p) => [p.conversation_id, p]));
    return channels
      .filter((c) => !c.channel_archived && !c.team_archived)
      .map((c) => {
        const p = byId.get(c.conversation_id);
        return { ...c, is_muted: p?.is_muted ?? false, is_pinned: p?.is_pinned ?? false, hidden: !!p?.hidden_at };
      });
  }, [channels, prefs]);

  async function setPref(c: Channel, patch: { p_is_muted?: boolean; p_is_pinned?: boolean }) {
    const { error: e } = await supabase.rpc("set_conversation_preferences", { p_conversation_id: c.conversation_id, ...patch });
    if (e) return Alert.alert("Couldn't save", friendlyError(e));
    refresh();
    await loadMine();
  }

  async function setHidden(c: Channel, hidden: boolean) {
    const { error: e } = await supabase.rpc("hide_conversation", { p_conversation_id: c.conversation_id, p_hidden: hidden });
    if (e) return Alert.alert(hidden ? "Couldn't hide the channel" : "Couldn't show the channel", /main channel/i.test(e.message) ? "A team's main channel can't be hidden." : friendlyError(e));
    refresh();
    await loadMine();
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
      isAdmin || owned.includes(c.team_id)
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
      refresh();
      void loadMine();
    }, [loadMine, refresh]),
  );

  const { sections, hiddenCount } = useMemo(() => {
    const byTeam = new Map<string, { title: string; data: Channel[] }>();
    for (const c of rows ?? []) {
      if (c.hidden && !showHidden) continue;
      const t = byTeam.get(c.team_id) ?? { title: c.team_name, data: [] };
      t.data.push(c);
      byTeam.set(c.team_id, t);
    }
    return {
      hiddenCount: (rows ?? []).filter((c) => c.hidden).length,
      sections: Array.from(byTeam.values())
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((t) => ({ ...t, data: t.data.sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) || Number(b.is_general) - Number(a.is_general) || a.channel_name.localeCompare(b.channel_name)) })),
    };
  }, [rows, showHidden]);

  if (listError && !rows) return <EmptyState title="Couldn't load teams" description={listError} />;
  if (!rows) return <Loading />;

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
            await Promise.all([reload(), loadMine()]);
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
      renderItem={({ item }) => <ChannelItem c={item} onLongPress={setMenu} />}
    />
    <ActionSheet visible={!!menu} title={menu ? `# ${menu.channel_name}` : undefined} onClose={() => setMenu(null)} actions={menu ? actionsFor(menu) : []} />
    </>
  );
}

const ChannelItem = memo(
  function ChannelItem({ c, onLongPress }: { c: Channel; onLongPress: (c: Channel) => void }) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => openChat(c.conversation_id)}
        onLongPress={() => onLongPress(c)}
        delayLongPress={300}
        accessibilityHint="Long-press for channel options"
        style={({ pressed }) => [st.row, pressed && { backgroundColor: colors.canvas }, c.hidden && { opacity: 0.55 }]}
      >
        {c.channel_visibility === "private" ? <Lock size={18} color={colors.ink500} /> : <Hash size={18} color={colors.ink500} />}
        <Text style={[st.name, c.unread_count > 0 && { fontWeight: "700", color: colors.ink900 }]} numberOfLines={1}>
          {c.channel_name}
        </Text>
        {c.is_pinned ? <Pin size={14} color={colors.ink400} accessibilityLabel="Pinned" /> : null}
        {c.is_muted ? <BellOff size={14} color={colors.ink400} accessibilityLabel="Muted" /> : null}
        <CountBadge count={c.unread_count} />
      </Pressable>
    );
  },
  (a, b) => a.onLongPress === b.onLongPress && reuseRows([a.c], [b.c], (c) => c.channel_id)[0] === a.c,
);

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
