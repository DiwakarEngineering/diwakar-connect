import { useCallback, useMemo, useState } from "react";
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Trash2, Video } from "lucide-react-native";
import type { Tables } from "@/lib/database.types";
import { duration, listTime } from "@/lib/format";
import { openChat } from "@/lib/open-chat";
import { reuseRows, useCachedState } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import { useSession } from "@/providers/session";
import { useLists } from "@/providers/activity";
import { usePeopleById } from "@/providers/people";
import { Avatar, EmptyState, Loading } from "@/components/ui";
import { ActionSheet } from "@/components/action-sheet";
import { colors } from "@/theme";

type Row = Tables<"calls"> & { joined: boolean };

/** Call history: calls in my chats (RLS), whether I joined, live calls to rejoin. */
export function CallHistory() {
  const { userId } = useSession();
  const { chats } = useLists();
  const [rows, setRows] = useCachedState<Row[] | null>("calls", null);
  const titles = useMemo(() => new Map((chats ?? []).map((c) => [c.conversation_id, { title: c.title, other: c.other_user_id }])), [chats]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editable, setEditable] = useState(false);
  const [menu, setMenu] = useState<Row | null>(null);

  const load = useCallback(async () => {
    const [calls, mine, hidden] = await Promise.all([
      supabase.from("calls").select("*").order("started_at", { ascending: false }).limit(150),
      supabase.from("call_participants").select("call_id").eq("user_id", userId).limit(500),
      supabase.from("call_history_hidden").select("call_id").limit(2000),
    ]);
    if (calls.error) return setError(friendlyError(calls.error, "Couldn't load call history."));
    const joined = new Set((mine.data ?? []).map((p) => p.call_id));
    // Calls I deleted from my history (needs the call history database update).
    const gone = new Set((hidden.data ?? []).map((h) => h.call_id));
    setEditable(!hidden.error);
    const list = (calls.data ?? [])
      .filter((c) => !gone.has(c.id))
      .slice(0, 100)
      .map((c) => ({ ...c, joined: joined.has(c.id) }));
    setRows((prev) => reuseRows(prev, list, (c) => c.id));
    setError(null);
  }, [setRows, userId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  const people = usePeopleById((rows ?? []).map((r) => r.started_by).concat(Array.from(titles.values()).map((t) => t.other)));

  async function remove(ids: string[] | null) {
    const { error: e } = ids ? await supabase.rpc("delete_call_history", { p_call_ids: ids }) : await supabase.rpc("clear_call_history");
    if (e) return Alert.alert("Couldn't delete", friendlyError(e));
    await load();
  }

  function clearAll() {
    Alert.alert("Clear call history?", "This removes ended calls from your history only. Others keep theirs.", [
      { text: "Cancel", style: "cancel" },
      { text: "Clear", style: "destructive", onPress: () => void remove(null) },
    ]);
  }

  if (error && !rows) return <EmptyState title="Couldn't load calls" description={error} />;
  if (!rows) return <Loading />;

  return (
    <>
    <FlatList
      style={{ backgroundColor: colors.white }}
      data={rows}
      keyExtractor={(r) => r.id}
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
      ListEmptyComponent={<EmptyState icon={<Phone color={colors.brand600} size={24} />} title="No calls yet" description="Start an audio or video call from any chat." />}
      contentContainerStyle={rows.length === 0 ? { flexGrow: 1 } : undefined}
      ItemSeparatorComponent={() => <View style={st.sep} />}
      ListHeaderComponent={
        editable && rows.some((r) => r.status === "ended") ? (
          <View style={st.header}>
            <Text style={st.hint}>Long-press a call to delete it</Text>
            <Pressable accessibilityRole="button" onPress={clearAll} hitSlop={8} style={st.clear}>
              <Trash2 size={14} color={colors.danger600} />
              <Text style={st.clearText}>Clear history</Text>
            </Pressable>
          </View>
        ) : undefined
      }
      renderItem={({ item }) => {
        const t = titles.get(item.conversation_id);
        const other = t?.other ? people.get(t.other) : undefined;
        const outgoing = item.started_by === userId;
        const missed = !outgoing && !item.joined && item.status === "ended";
        const live = item.status === "active";
        const Icon = missed ? PhoneMissed : outgoing ? PhoneOutgoing : PhoneIncoming;
        return (
          <View style={st.row}>
            <Pressable
              accessibilityRole="button"
              onPress={() => openChat(item.conversation_id)}
              onLongPress={editable && item.status === "ended" ? () => setMenu(item) : undefined}
              delayLongPress={300}
              style={({ pressed }) => [st.main, pressed && { opacity: 0.6 }]}
            >
            <Avatar name={t?.title ?? "Call"} path={other?.avatar_path} userId={t?.other ?? item.conversation_id} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[st.title, missed && { color: colors.danger600 }]} numberOfLines={1}>{t?.title ?? "Team channel call"}</Text>
              <View style={st.line}>
                <Icon size={14} color={missed ? colors.danger600 : colors.ink500} />
                <Text style={st.sub}>
                  {live ? "Live now" : missed ? "Missed" : outgoing ? "Outgoing" : "Incoming"} · {item.media === "audio" ? "Audio" : "Video"}
                  {item.ended_at ? ` · ${duration(item.started_at, item.ended_at)}` : ""}
                </Text>
              </View>
            </View>
            </Pressable>
            {live ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Join call"
                onPress={() => router.push({ pathname: "/call/[conversationId]", params: { conversationId: item.conversation_id, media: item.media } })}
                style={st.join}
              >
                {item.media === "audio" ? <Phone size={16} color={colors.white} /> : <Video size={16} color={colors.white} />}
                <Text style={st.joinText}>Join</Text>
              </Pressable>
            ) : (
              <Text style={st.time}>{listTime(item.started_at)}</Text>
            )}
          </View>
        );
      }}
    />
    <ActionSheet
      visible={!!menu}
      title={menu ? (titles.get(menu.conversation_id)?.title ?? "Call") : undefined}
      onClose={() => setMenu(null)}
      actions={
        menu
          ? [
              {
                label: "Delete from call history",
                danger: true,
                icon: <Trash2 size={20} color={colors.danger600} />,
                onPress: () => void remove([menu.id]),
              },
            ]
          : []
      }
    />
    </>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  main: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  title: { fontSize: 16, fontWeight: "600", color: colors.ink900 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  sub: { fontSize: 13, color: colors.ink500 },
  time: { fontSize: 12, color: colors.ink400 },
  join: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.success600, paddingHorizontal: 12, height: 34, borderRadius: 17 },
  joinText: { color: colors.white, fontWeight: "700", fontSize: 13 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 8 },
  hint: { fontSize: 12, color: colors.ink400 },
  clear: { flexDirection: "row", alignItems: "center", gap: 5 },
  clearText: { fontSize: 13, fontWeight: "600", color: colors.danger600 },
  sep: { height: 1, backgroundColor: colors.line, marginLeft: 72 },
});
