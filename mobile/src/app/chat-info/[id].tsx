import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Users } from "lucide-react-native";
import { useMeta } from "@/chat/use-conversation";
import { Avatar, EmptyState, Loading } from "@/components/ui";
import { usePeopleById } from "@/providers/people";
import { useSession } from "@/providers/session";
import { colors } from "@/theme";

const NONE: string[] = [];

/** Who is in a group chat. Opens from the chat's name. */
export default function ChatInfo() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  const { meta, error } = useMeta(id, userId);
  const people = usePeopleById(meta?.memberIds ?? NONE);
  if (error) return <EmptyState title="Couldn't open the details" description={error} />;
  if (!meta) return <Loading />;
  const nameOf = (u: string) => people.get(u)?.display_name ?? "Someone";
  const members = [...meta.memberIds].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const title =
    meta.title ||
    members
      .filter((u) => u !== userId)
      .slice(0, 3)
      .map((u) => nameOf(u).split(" ")[0])
      .join(", ");
  return (
    <ScrollView style={{ backgroundColor: colors.canvas }} contentContainerStyle={st.page}>
      <View style={st.head}>
        <View style={st.icon}>
          <Users size={22} color={colors.brand700} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={st.title}>{title}</Text>
          <Text style={st.sub}>{`Group chat · ${members.length} members`}</Text>
        </View>
      </View>
      <View style={st.card}>
        <Text style={st.cardTitle}>{`Members · ${members.length}`}</Text>
        {members.map((u) => (
          <View key={u} style={st.person}>
            <Avatar name={nameOf(u)} path={people.get(u)?.avatar_path} userId={u} availability={people.get(u)?.availability} showPresence profileCard size="sm" />
            <View style={{ flex: 1 }}>
              <Text style={st.name} numberOfLines={1}>
                {nameOf(u)}
                {u === userId ? " (you)" : ""}
              </Text>
              {people.get(u)?.title ? (
                <Text style={st.sub} numberOfLines={1}>
                  {people.get(u)?.title}
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const st = StyleSheet.create({
  page: { padding: 16, gap: 14, paddingBottom: 40 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  icon: { width: 48, height: 48, borderRadius: 14, backgroundColor: colors.brand50, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 20, fontWeight: "700", color: colors.ink900 },
  sub: { fontSize: 13, color: colors.ink500 },
  card: { backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 12 },
  cardTitle: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  person: { flexDirection: "row", alignItems: "center", gap: 12 },
  name: { fontSize: 15, color: colors.ink900 },
});
