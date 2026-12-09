import { useEffect, useState } from "react";
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Check, Search, X } from "lucide-react-native";
import type { RpcRow } from "@/lib/database.types";
import { friendlyError, supabase } from "@/lib/supabase";
import { Avatar, Button, EmptyState, IconButton, Loading } from "@/components/ui";
import { colors } from "@/theme";

type Entry = RpcRow<"search_directory">;

/**
 * Pick colleagues to add to a running call. In a 1:1 call this turns it into a group call
 * (same as the website); in groups and channels the people picked are rung.
 */
export function AddPeopleSheet({
  visible,
  onClose,
  exclude,
  direct,
  busy,
  onConfirm,
}: {
  visible: boolean;
  onClose: () => void;
  /** Already in the call (and me). */
  exclude: Set<string>;
  direct: boolean;
  busy: boolean;
  onConfirm: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Entry[]>([]);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(
      async () => {
        const { data, error: e } = await supabase.rpc("search_directory", { p_query: query.trim() || null, p_limit: 60 });
        if (e) return setError(friendlyError(e, "Couldn't load people."));
        setError(null);
        setRows((data ?? []).filter((p) => p.employment_status === "active" && !exclude.has(p.id)));
      },
      query ? 220 : 0,
    );
    return () => clearTimeout(t);
  }, [exclude, query, visible]);

  useEffect(() => {
    if (visible) return;
    const t = setTimeout(() => {
      setQuery("");
      setPicked([]);
    }, 0);
    return () => clearTimeout(t);
  }, [visible]);

  const toggle = (p: Entry) => setPicked((cur) => (cur.some((x) => x.id === p.id) ? cur.filter((x) => x.id !== p.id) : [...cur, p].slice(0, 10)));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.white }} edges={["top", "bottom"]}>
        <View style={st.head}>
          <IconButton label="Cancel" onPress={onClose}>
            <X size={22} color={colors.ink600} />
          </IconButton>
          <Text style={st.title}>Add people to this call</Text>
          <View style={{ width: 44 }} />
        </View>
        <Text style={st.hint}>
          {direct ? "This turns the call into a group call: everyone moves to a group chat with the people you add, and they're rung." : "The people you pick are rung and can join straight away."}
        </Text>
        <View style={st.searchBox}>
          <Search size={18} color={colors.ink400} />
          <TextInput value={query} onChangeText={setQuery} placeholder="Search by name, title or department" placeholderTextColor={colors.ink400} style={st.searchInput} autoCorrect={false} accessibilityLabel="Search people" />
        </View>
        {picked.length ? (
          <View style={st.picked}>
            {picked.map((p) => (
              <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={`Remove ${p.display_name}`} onPress={() => toggle(p)} style={st.pickedChip}>
                <Text style={st.pickedText} numberOfLines={1}>{p.display_name.split(" ")[0]}</Text>
                <X size={13} color={colors.brand800} />
              </Pressable>
            ))}
          </View>
        ) : null}
        {error && !rows ? (
          <EmptyState title="Couldn't load people" description={error} />
        ) : !rows ? (
          <Loading />
        ) : (
          <FlatList
            data={rows}
            keyExtractor={(p) => p.id}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<EmptyState title="No one matches" />}
            renderItem={({ item }) => {
              const on = picked.some((x) => x.id === item.id);
              return (
                <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => toggle(item)} style={[st.row, on && { backgroundColor: colors.brand50 }]}>
                  <Avatar name={item.display_name} path={item.avatar_path} userId={item.id} size="md" />
                  <View style={{ flex: 1 }}>
                    <Text style={st.name} numberOfLines={1}>{item.display_name}</Text>
                    {item.title ? <Text style={st.sub} numberOfLines={1}>{item.title}</Text> : null}
                  </View>
                  <View style={[st.box, on && { backgroundColor: colors.brand600, borderColor: colors.brand600 }]}>{on ? <Check size={15} color={colors.white} /> : null}</View>
                </Pressable>
              );
            }}
          />
        )}
        <View style={st.foot}>
          <Button
            title={picked.length ? (direct ? `Add ${picked.length} and continue as group call` : `Ring ${picked.length === 1 ? "1 person" : `${picked.length} people`}`) : "Choose people"}
            disabled={picked.length === 0}
            loading={busy}
            onPress={() => onConfirm(picked.map((p) => p.id))}
          />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.line },
  title: { fontSize: 17, fontWeight: "700", color: colors.ink900 },
  hint: { fontSize: 13, color: colors.ink500, paddingHorizontal: 16, paddingTop: 10 },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, margin: 12, height: 44, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.canvas, paddingHorizontal: 12 },
  searchInput: { flex: 1, fontSize: 16, color: colors.ink900 },
  picked: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 12, paddingBottom: 8 },
  pickedChip: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: colors.brand50, borderWidth: 1, borderColor: colors.brand200, borderRadius: 14, paddingHorizontal: 10, height: 28, maxWidth: 140 },
  pickedText: { fontSize: 13, fontWeight: "600", color: colors.brand800, flexShrink: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  name: { fontSize: 16, fontWeight: "600", color: colors.ink900 },
  sub: { fontSize: 13, color: colors.ink500 },
  box: { width: 24, height: 24, borderRadius: 7, borderWidth: 1.5, borderColor: colors.ink300, alignItems: "center", justifyContent: "center" },
  foot: { padding: 12, borderTopWidth: 1, borderTopColor: colors.line },
});
