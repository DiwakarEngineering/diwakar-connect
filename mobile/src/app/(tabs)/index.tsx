import { memo, useEffect, useMemo, useState } from "react";
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { router, Stack } from "expo-router";
import { Archive, ArchiveRestore, BellOff, CheckCheck, EyeOff, Hash, Link2, MailWarning, MessageSquarePlus, Pin, PinOff, Search, Star, StarOff, Trash2, Users, Bell } from "lucide-react-native";
import { config } from "@/lib/config";
import { listTime } from "@/lib/format";
import { openChat } from "@/lib/open-chat";
import { friendlyError, supabase } from "@/lib/supabase";
import { forgetConversation } from "@/chat/conversation-cache";
import { useSession } from "@/providers/session";
import { usePeopleById, type Person } from "@/providers/people";
import { useActivityActions, useLists, type ChatRow as Row } from "@/providers/activity";
import { ActionSheet } from "@/components/action-sheet";
import { Avatar, CountBadge, EmptyState, IconButton, Loading } from "@/components/ui";
import { colors } from "@/theme";

// Works with both the current and the upgraded database (favourites / channels arrive with the chat-workspace migration).
type Filter = "all" | "unread" | "chats" | "channels" | "archived";
const FILTERS: { id: Exclude<Filter, "archived">; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "chats", label: "Chats" },
  { id: "channels", label: "Channels" },
];

export default function ChatList() {
  const { userId } = useSession();
  const { chats, listError } = useLists();
  const { reload } = useActivityActions();
  /** What the server found for a search (it also looks in names the list doesn't show). */
  const [found, setFound] = useState<{ query: string; rows: Row[] } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [menuFor, setMenuFor] = useState<Row | null>(null);

  const query = search.trim();
  useEffect(() => {
    if (!query) return;
    let live = true;
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc("list_my_conversations", { p_search: query, p_limit: 300 });
      if (live && data) setFound({ query, rows: data });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, chats]);

  const rows = useMemo(() => {
    if (!query || !chats) return chats;
    if (found?.query === query) return found.rows;
    // Until the server answers: what matches in the list already here.
    const q = query.toLowerCase();
    return chats.filter((r) => r.title.toLowerCase().includes(q) || r.team_name?.toLowerCase().includes(q));
  }, [chats, found, query]);

  const people = usePeopleById(useMemo(() => (rows ?? []).flatMap((r) => [r.other_user_id, r.last_sender_id]), [rows]));

  const visible = useMemo(() => {
    // Archived chats have their own list; searching looks everywhere.
    let list = (rows ?? []).filter((r) => (query ? true : filter === "archived" ? r.is_archived : !r.is_archived));
    if (filter === "unread") list = list.filter((r) => r.unread_count > 0);
    if (filter === "chats") list = list.filter((r) => r.kind !== "channel");
    if (filter === "channels") list = list.filter((r) => r.kind === "channel");
    if (filter === "all" && !query) {
      list = list.filter((r) => r.kind !== "channel" || r.unread_count > 0 || r.is_pinned || r.is_favorite || r.last_message_preview);
    }
    // Favourites first, then pinned, then most recent (the server already orders pinned/recent).
    return [...list].sort((a, b) => Number(!!b.is_favorite) - Number(!!a.is_favorite));
  }, [filter, query, rows]);

  const archived = useMemo(() => (chats ?? []).filter((r) => r.is_archived), [chats]);
  const archivedUnread = archived.filter((r) => r.unread_count > 0 && !r.is_muted).length;

  async function archive(row: Row) {
    const on = !row.is_archived;
    const { error: e } = await supabase.rpc("archive_conversations", { p_conversation_ids: [row.conversation_id], p_archived: on });
    if (e) return optionError(on ? "Couldn't archive the chat" : "Couldn't unarchive the chat", e);
    void reload();
  }

  async function setPref(row: Row, patch: { p_is_pinned?: boolean; p_is_muted?: boolean; p_is_favorite?: boolean }) {
    const { error: e } = await supabase.rpc("set_conversation_preferences", { p_conversation_id: row.conversation_id, ...patch });
    if (e) Alert.alert("Couldn't save", friendlyError(e));
    void reload();
  }

  // The newer options need the chat-options database update; say so plainly if it's missing.
  const optionError = (title: string, e: { message?: string; code?: string } | null) =>
    Alert.alert(
      title,
      /function .* does not exist|could not find the function|PGRST202/i.test(`${e?.message ?? ""} ${e?.code ?? ""}`)
        ? "This option needs the latest database update. Ask your administrator to apply it."
        : friendlyError(e),
    );
  const done = () => {
    void reload();
  };

  async function markUnread(row: Row) {
    const { error: e } = await supabase.rpc("mark_conversation_unread", { p_conversation_id: row.conversation_id });
    if (e) return optionError("Couldn't mark as unread", e);
    done();
  }

  async function hide(row: Row, hidden = true) {
    const { error: e } = await supabase.rpc("hide_conversation", { p_conversation_id: row.conversation_id, p_hidden: hidden });
    if (e) return optionError(hidden ? "Couldn't hide the chat" : "Couldn't show the chat", e);
    done();
    if (hidden)
      Alert.alert("Chat hidden", "It comes back when there's a new message. Search finds it any time.", [
        { text: "Undo", onPress: () => void hide(row, false) },
        { text: "OK", style: "cancel" },
      ]);
  }

  function confirmDelete(row: Row) {
    Alert.alert(
      "Delete this chat?",
      "The chat and its history are removed for you only; everyone else keeps their copy. If someone sends a new message, the chat comes back starting from that message.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            const { error: e } = await supabase.rpc("delete_conversation_for_me", { p_conversation_id: row.conversation_id });
            if (e) return optionError("Couldn't delete the chat", e);
            forgetConversation(row.conversation_id);
            done();
          },
        },
      ],
    );
  }

  function copyLink(row: Row) {
    const path = row.kind === "channel" && row.team_id && row.channel_id ? `/teams/${row.team_id}/${row.channel_id}` : `/chat/${row.conversation_id}`;
    void Clipboard.setStringAsync(`${config.siteUrl}${path}`).then(() => Alert.alert("Link copied", "Only members of this chat can open it."));
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.white }}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <IconButton label="New chat" onPress={() => router.push("/new-chat")}>
              <MessageSquarePlus color={colors.brand600} size={22} />
            </IconButton>
          ),
        }}
      />
      <View style={st.top}>
        <View style={st.searchBox}>
          <Search size={18} color={colors.ink400} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search chats and channels"
            placeholderTextColor={colors.ink400}
            style={st.searchInput}
            accessibilityLabel="Search chats and channels"
            returnKeyType="search"
          />
        </View>
        <View style={st.filters} accessibilityRole="tablist">
          {FILTERS.map((f) => (
            <Pressable
              key={f.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: filter === f.id }}
              onPress={() => setFilter(f.id)}
              style={[st.chip, filter === f.id && st.chipOn]}
            >
              <Text style={[st.chipText, filter === f.id && st.chipTextOn]}>{f.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      {listError && rows === null ? (
        <EmptyState title="Couldn't load chats" description={listError} />
      ) : rows === null ? (
        <Loading />
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(r) => r.conversation_id}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={colors.brand600}
              colors={[colors.brand600]}
              onRefresh={async () => {
                setRefreshing(true);
                await reload();
                setRefreshing(false);
              }}
            />
          }
          ListHeaderComponent={
            !query && (archived.length || filter === "archived") ? (
              <Pressable accessibilityRole="button" accessibilityState={{ selected: filter === "archived" }} onPress={() => setFilter(filter === "archived" ? "all" : "archived")} style={[st.archived, filter === "archived" && { backgroundColor: colors.brand50 }]}>
                <View style={st.archivedIcon}>
                  <Archive size={18} color={colors.ink600} />
                </View>
                <Text style={[st.archivedText, archivedUnread > 0 && { fontWeight: "700", color: colors.ink900 }]}>{`Archived (${archived.length})`}</Text>
                <CountBadge count={archivedUnread} />
              </Pressable>
            ) : undefined
          }
          ListEmptyComponent={
            <EmptyState
              icon={<MessageSquarePlus color={colors.brand600} size={24} />}
              title={search ? "Nothing matches" : filter === "unread" ? "You're all caught up" : filter === "archived" ? "Nothing archived" : filter === "channels" ? "No channels yet" : "No chats yet"}
              description={!search && filter === "all" ? "Tap the new-chat button to message a colleague or a group." : undefined}
            />
          }
          renderItem={({ item }) => (
            <ChatRow
              row={item}
              me={userId}
              other={item.other_user_id ? people.get(item.other_user_id) : undefined}
              senderName={item.last_sender_id ? people.get(item.last_sender_id)?.display_name : undefined}
              onLongPress={setMenuFor}
            />
          )}
          ItemSeparatorComponent={Separator}
          initialNumToRender={12}
          windowSize={11}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={visible.length === 0 ? { flexGrow: 1 } : undefined}
        />
      )}
      <ActionSheet
        visible={!!menuFor}
        title={menuFor?.title}
        onClose={() => setMenuFor(null)}
        actions={
          menuFor
            ? [
                ...(menuFor.is_favorite === undefined
                  ? []
                  : [
                      {
                        label: menuFor.is_favorite ? "Remove from favorites" : "Add to favorites",
                        icon: menuFor.is_favorite ? <StarOff size={20} color={colors.ink600} /> : <Star size={20} color={colors.ink600} />,
                        onPress: () => void setPref(menuFor, { p_is_favorite: !menuFor.is_favorite }),
                      },
                    ]),
                {
                  label: menuFor.is_pinned ? "Unpin" : "Pin to top",
                  icon: menuFor.is_pinned ? <PinOff size={20} color={colors.ink600} /> : <Pin size={20} color={colors.ink600} />,
                  onPress: () => void setPref(menuFor, { p_is_pinned: !menuFor.is_pinned }),
                },
                {
                  label: menuFor.is_muted ? "Unmute" : "Mute",
                  icon: menuFor.is_muted ? <Bell size={20} color={colors.ink600} /> : <BellOff size={20} color={colors.ink600} />,
                  onPress: () => void setPref(menuFor, { p_is_muted: !menuFor.is_muted }),
                },
                menuFor.unread_count > 0
                  ? {
                      label: "Mark as read",
                      icon: <CheckCheck size={20} color={colors.ink600} />,
                      onPress: () =>
                        void supabase.rpc("mark_conversation_read", { p_conversation_id: menuFor.conversation_id }).then(done),
                    }
                  : { label: "Mark as unread", icon: <MailWarning size={20} color={colors.ink600} />, onPress: () => void markUnread(menuFor) },
                { label: "Copy link to chat", icon: <Link2 size={20} color={colors.ink600} />, onPress: () => copyLink(menuFor) },
                ...(menuFor.is_archived === undefined
                  ? []
                  : [
                      {
                        label: menuFor.is_archived ? "Unarchive" : "Archive",
                        icon: menuFor.is_archived ? <ArchiveRestore size={20} color={colors.ink600} /> : <Archive size={20} color={colors.ink600} />,
                        onPress: () => void archive(menuFor),
                      },
                    ]),
                ...(menuFor.kind !== "channel"
                  ? [
                      { label: "Hide", icon: <EyeOff size={20} color={colors.ink600} />, onPress: () => void hide(menuFor) },
                      { label: "Delete chat", icon: <Trash2 size={20} color={colors.danger600} />, danger: true, onPress: () => confirmDelete(menuFor) },
                    ]
                  : []),
              ]
            : []
        }
      />
    </View>
  );
}

const Separator = () => <View style={st.sep} />;

/** One chat; redrawn only when something shown in it changes. */
const ChatRow = memo(function ChatRow({ row, me, other, senderName, onLongPress }: { row: Row; me: string; other: Person | undefined; senderName: string | undefined; onLongPress: (row: Row) => void }) {
  const sender = row.last_sender_id ? (row.last_sender_id === me ? "You" : senderName?.split(" ")[0]) : undefined;
  const preview =
    row.last_message_preview === null
      ? row.kind === "channel"
        ? "No posts yet"
        : "No messages yet"
      : row.last_message_kind === "system"
        ? `${row.last_sender_id ? `${sender ?? "Someone"} ` : ""}${row.last_message_preview}`
        : !row.last_sender_id
          ? row.last_message_preview // posted by another app (e.g. Diwakar Suite): no sender to name
          : row.kind !== "direct" || row.last_sender_id === me
            ? `${sender ?? "Someone"}: ${row.last_message_preview}`
            : row.last_message_preview;
  const unread = row.unread_count > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Long-press for options"
      onPress={() => openChat(row.conversation_id)}
      onLongPress={() => onLongPress(row)}
      style={({ pressed }) => [st.row, pressed && { backgroundColor: colors.canvas }]}
    >
      {row.kind === "direct" ? (
        <Avatar name={row.title} path={other?.avatar_path} userId={row.other_user_id ?? undefined} availability={other?.availability} showPresence profileCard />
      ) : (
        <View style={[st.groupIcon, row.kind === "channel" ? { backgroundColor: colors.brand50, borderRadius: 14 } : null]}>
          {row.kind === "channel" ? <Hash size={20} color={colors.brand700} /> : <Users size={20} color="#2B4C9B" />}
        </View>
      )}
      <View style={{ flex: 1, gap: 3 }}>
        <View style={st.line}>
          <Text style={[st.title, unread && { fontWeight: "700" }]} numberOfLines={1}>
            {row.title}
            {row.kind === "channel" && row.team_name && row.team_name !== row.title ? <Text style={st.team}>{`  ·  ${row.team_name}`}</Text> : null}
          </Text>
          <Text style={[st.time, unread && { color: colors.brand700, fontWeight: "700" }]}>{listTime(row.last_message_at)}</Text>
        </View>
        <View style={st.line}>
          {row.is_favorite ? <Star size={13} color={colors.brand500} fill={colors.brand500} /> : null}
          {row.is_pinned ? <Pin size={13} color={colors.ink400} /> : null}
          {row.is_muted ? <BellOff size={13} color={colors.ink400} /> : null}
          {row.is_archived ? <Archive size={13} color={colors.ink400} accessibilityLabel="Archived" /> : null}
          <Text style={[st.preview, unread && { color: colors.ink800 }]} numberOfLines={1}>
            {preview}
          </Text>
          {unread && !row.is_muted && row.is_marked_unread && row.unread_count === 1 ? (
            <View style={st.markedDot} accessibilityLabel="Marked as unread" />
          ) : unread && !row.is_muted ? (
            <CountBadge count={row.unread_count} />
          ) : null}
          {unread && row.is_muted ? <View style={st.mutedDot} /> : null}
        </View>
      </View>
    </Pressable>
  );
});

const st = StyleSheet.create({
  archived: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.line },
  archivedIcon: { width: 44, height: 36, borderRadius: 18, backgroundColor: colors.ink100, alignItems: "center", justifyContent: "center" },
  archivedText: { flex: 1, fontSize: 15, fontWeight: "500", color: colors.ink800 },
  markedDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.brand600 },
  top: { paddingHorizontal: 16, paddingBottom: 10, gap: 10, borderBottomWidth: 1, borderBottomColor: colors.line },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, height: 42, borderRadius: 12, backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12 },
  searchInput: { flex: 1, fontSize: 15, color: colors.ink900 },
  filters: { flexDirection: "row", gap: 6 },
  chip: { paddingHorizontal: 14, height: 32, borderRadius: 16, backgroundColor: colors.ink100, justifyContent: "center" },
  chipOn: { backgroundColor: colors.brand600 },
  chipText: { fontSize: 13, fontWeight: "600", color: colors.ink600 },
  chipTextOn: { color: colors.white },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  groupIcon: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#E7EEFF", alignItems: "center", justifyContent: "center" },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flex: 1, fontSize: 16, fontWeight: "600", color: colors.ink900 },
  team: { fontSize: 13, fontWeight: "400", color: colors.ink400 },
  time: { fontSize: 12, color: colors.ink400 },
  preview: { flex: 1, fontSize: 14, color: colors.ink500 },
  mutedDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.ink300 },
  sep: { height: 1, backgroundColor: colors.line, marginLeft: 72 },
});
