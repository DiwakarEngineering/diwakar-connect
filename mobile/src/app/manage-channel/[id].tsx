import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { Archive, ArchiveRestore, Hash, Lock, Trash2, UserMinus, UserPlus } from "lucide-react-native";
import type { Tables } from "@/lib/database.types";
import { readCache } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import { useSession } from "@/providers/session";
import type { ChannelRow } from "@/providers/activity";
import { usePeopleById } from "@/providers/people";
import { Avatar, Button, EmptyState, Field, Loading } from "@/components/ui";
import { colors } from "@/theme";

type Channel = Tables<"channels">;

/** Channel settings (same as the website's team page): name, description, privacy, members, archive and delete. */
export default function ManageChannel() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId } = useSession();
  const [channel, setChannel] = useState<Channel | null>(null);
  const [teamName, setTeamName] = useState("");
  const [teamMembers, setTeamMembers] = useState<string[]>([]);
  const [members, setMembers] = useState<string[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", description: "", visibility: "standard" as Channel["visibility"] });
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const about = (teamId: string) =>
      Promise.all([
        supabase.from("teams").select("name").eq("id", teamId).maybeSingle(),
        supabase.from("team_members").select("user_id").eq("team_id", teamId),
        supabase.from("channel_members").select("user_id").eq("channel_id", id),
        supabase.rpc("can_manage_team", { p_team: teamId }),
      ]);
    // Usually the team is known from my channel list: ask for everything together.
    const known = readCache<ChannelRow[] | null>("channels")?.find((c) => c.channel_id === id)?.team_id;
    const early = known ? about(known) : null;
    const { data: ch, error: e } = await supabase.from("channels").select("*").eq("id", id).maybeSingle();
    if (e || !ch) return setError(e ? friendlyError(e) : "This channel no longer exists or you can't see it.");
    const [team, tm, cm, manage] = await (early && known === ch.team_id ? early : about(ch.team_id));
    setChannel(ch);
    setForm({ name: ch.name, description: ch.description ?? "", visibility: ch.visibility });
    setTeamName(team.data?.name ?? "");
    setTeamMembers((tm.data ?? []).map((r) => r.user_id));
    setMembers((cm.data ?? []).map((r) => r.user_id));
    setCanManage(!!manage.data);
    setError(null);
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch: state is set when the request resolves
    void load();
  }, [load]);

  const isPrivate = channel?.visibility === "private";
  const shown = isPrivate ? members : teamMembers;
  const addable = useMemo(() => (isPrivate ? teamMembers.filter((u) => !members.includes(u)) : []), [isPrivate, members, teamMembers]);
  const people = usePeopleById([...teamMembers, ...members]);
  const nameOf = (u: string) => people.get(u)?.display_name ?? "Someone";
  const byName = (a: string, b: string) => nameOf(a).localeCompare(nameOf(b));

  if (error) return <EmptyState title="Couldn't open channel settings" description={error} />;
  if (!channel) return <Loading />;

  const dirty = form.name.trim() !== channel.name || form.description.trim() !== (channel.description ?? "") || form.visibility !== channel.visibility;

  async function save() {
    if (!channel) return;
    const name = form.name.trim();
    if (!name) return Alert.alert("Channel name is required");
    if (name.length > 50) return Alert.alert("Keep the name under 50 characters");
    if (form.description.trim().length > 300) return Alert.alert("Keep the description under 300 characters");
    setSaving(true);
    const { error: e } = await supabase
      .from("channels")
      .update({ name: channel.is_general ? channel.name : name, description: form.description.trim() || null, visibility: channel.is_general ? channel.visibility : form.visibility })
      .eq("id", channel.id);
    setSaving(false);
    if (e) return Alert.alert("Couldn't save", e.code === "23505" ? "This team already has a channel with that name." : friendlyError(e));
    await load();
    Alert.alert("Channel updated");
  }

  async function addMember(u: string) {
    if (!channel) return;
    setBusyId(u);
    const { error: e } = await supabase.from("channel_members").insert({ channel_id: channel.id, user_id: u });
    setBusyId(null);
    if (e) return Alert.alert("Couldn't add", friendlyError(e));
    await load();
  }

  function removeMember(u: string) {
    if (!channel) return;
    Alert.alert(u === userId ? "Leave this channel?" : `Remove ${nameOf(u)}?`, u === userId ? "You won't see it any more unless someone adds you back." : `${nameOf(u)} won't see #${channel.name} any more.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: u === userId ? "Leave" : "Remove",
        style: "destructive",
        onPress: async () => {
          setBusyId(u);
          const { error: e } = await supabase.from("channel_members").delete().match({ channel_id: channel.id, user_id: u });
          setBusyId(null);
          if (e) return Alert.alert("Couldn't remove", friendlyError(e));
          if (u === userId) return router.back();
          await load();
        },
      },
    ]);
  }

  function archive() {
    if (!channel) return;
    const on = !channel.archived_at;
    Alert.alert(on ? `Archive #${channel.name}?` : `Restore #${channel.name}?`, on ? "It disappears from everyone's list. Messages are kept and you can restore it on the website." : "It comes back for everyone in the team.", [
      { text: "Cancel", style: "cancel" },
      {
        text: on ? "Archive" : "Restore",
        style: on ? "destructive" : "default",
        onPress: async () => {
          const { error: e } = await supabase.from("channels").update({ archived_at: on ? new Date().toISOString() : null }).eq("id", channel.id);
          if (e) return Alert.alert("Couldn't save", friendlyError(e));
          if (on) router.back();
          else await load();
        },
      },
    ]);
  }

  function remove() {
    if (!channel) return;
    Alert.alert(`Delete #${channel.name}?`, "All its messages and files are deleted for everyone. This can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const { error: e } = await supabase.from("channels").delete().eq("id", channel.id);
          if (e) return Alert.alert("Couldn't delete", friendlyError(e));
          router.back();
        },
      },
    ]);
  }

  return (
    <ScrollView style={{ backgroundColor: colors.canvas }} contentContainerStyle={st.page} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: canManage ? "Manage channel" : "Channel info" }} />

      <View style={st.head}>
        <View style={st.headIcon}>{isPrivate ? <Lock size={20} color={colors.brand600} /> : <Hash size={20} color={colors.brand600} />}</View>
        <View style={{ flex: 1 }}>
          <Text style={st.headTitle} numberOfLines={1}>{channel.name}</Text>
          <Text style={st.headSub} numberOfLines={1}>
            {teamName}
            {channel.archived_at ? " · Archived" : ""}
          </Text>
        </View>
      </View>

      <View style={st.card}>
        <Text style={st.cardTitle}>Details</Text>
        {canManage ? (
          <>
            <Field label="Channel name" value={form.name} onChangeText={(v) => setForm((f) => ({ ...f, name: v }))} editable={!channel.is_general} maxLength={50} />
            {channel.is_general ? <Text style={st.hint}>A team&apos;s General channel can&apos;t be renamed.</Text> : null}
            <Field label="Description" value={form.description} onChangeText={(v) => setForm((f) => ({ ...f, description: v }))} placeholder="What's this channel for?" multiline maxLength={300} style={{ height: 84, paddingTop: 12, textAlignVertical: "top" }} />
            {!channel.is_general ? (
              <View style={{ gap: 6 }}>
                <Text style={st.label}>Privacy</Text>
                <View style={st.segment}>
                  {(["standard", "private"] as const).map((v) => (
                    <Pressable key={v} accessibilityRole="button" accessibilityState={{ selected: form.visibility === v }} onPress={() => setForm((f) => ({ ...f, visibility: v }))} style={[st.segBtn, form.visibility === v && st.segOn]}>
                      {v === "private" ? <Lock size={14} color={form.visibility === v ? colors.brand700 : colors.ink500} /> : <Hash size={14} color={form.visibility === v ? colors.brand700 : colors.ink500} />}
                      <Text style={[st.segText, form.visibility === v && { color: colors.brand700 }]}>{v === "private" ? "Private" : "Everyone in team"}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}
            <Button title="Save changes" onPress={() => void save()} loading={saving} disabled={!dirty} />
          </>
        ) : (
          <Text style={st.body}>{channel.description || "No description."}</Text>
        )}
      </View>

      <View style={st.card}>
        <Text style={st.cardTitle}>
          Members · {shown.length}
        </Text>
        {!isPrivate ? <Text style={st.hint}>Everyone in {teamName || "the team"} can see this channel.</Text> : null}
        {[...shown].sort(byName).map((u) => (
          <View key={u} style={st.person}>
            <Avatar name={nameOf(u)} path={people.get(u)?.avatar_path} userId={u} size="sm" />
            <Text style={st.personName} numberOfLines={1}>
              {nameOf(u)}
              {u === userId ? " (you)" : ""}
            </Text>
            {isPrivate && (canManage || u === userId) ? (
              <Pressable accessibilityRole="button" accessibilityLabel={u === userId ? "Leave channel" : `Remove ${nameOf(u)}`} onPress={() => removeMember(u)} disabled={busyId === u} hitSlop={8} style={st.iconBtn}>
                <UserMinus size={18} color={colors.danger600} />
              </Pressable>
            ) : null}
          </View>
        ))}
      </View>

      {canManage && isPrivate && addable.length ? (
        <View style={st.card}>
          <Text style={st.cardTitle}>Add from {teamName || "the team"}</Text>
          {[...addable].sort(byName).map((u) => (
            <View key={u} style={st.person}>
              <Avatar name={nameOf(u)} path={people.get(u)?.avatar_path} userId={u} size="sm" />
              <Text style={st.personName} numberOfLines={1}>{nameOf(u)}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Add ${nameOf(u)}`} onPress={() => void addMember(u)} disabled={busyId === u} hitSlop={8} style={st.addBtn}>
                <UserPlus size={15} color={colors.brand700} />
                <Text style={st.addText}>Add</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {canManage && !channel.is_general ? (
        <View style={st.card}>
          <Pressable accessibilityRole="button" onPress={archive} style={st.danger}>
            {channel.archived_at ? <ArchiveRestore size={18} color={colors.ink700} /> : <Archive size={18} color={colors.ink700} />}
            <Text style={st.dangerText}>{channel.archived_at ? "Restore channel" : "Archive channel"}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={remove} style={st.danger}>
            <Trash2 size={18} color={colors.danger600} />
            <Text style={[st.dangerText, { color: colors.danger600 }]}>Delete channel</Text>
          </Pressable>
        </View>
      ) : null}
    </ScrollView>
  );
}

const st = StyleSheet.create({
  page: { padding: 16, gap: 14, paddingBottom: 40 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  headIcon: { width: 44, height: 44, borderRadius: 12, backgroundColor: colors.brand50, alignItems: "center", justifyContent: "center" },
  headTitle: { fontSize: 20, fontWeight: "700", color: colors.ink900 },
  headSub: { fontSize: 13, color: colors.ink500, marginTop: 2 },
  card: { backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 12 },
  cardTitle: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  label: { fontSize: 14, fontWeight: "600", color: colors.ink700 },
  hint: { fontSize: 13, color: colors.ink500, marginTop: -4 },
  body: { fontSize: 15, color: colors.ink700 },
  segment: { flexDirection: "row", gap: 8 },
  segBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.line },
  segOn: { borderColor: colors.brand500, backgroundColor: colors.brand50 },
  segText: { fontSize: 14, fontWeight: "600", color: colors.ink600 },
  person: { flexDirection: "row", alignItems: "center", gap: 12 },
  personName: { flex: 1, fontSize: 15, color: colors.ink900 },
  iconBtn: { padding: 6 },
  addBtn: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.brand50 },
  addText: { fontSize: 13, fontWeight: "700", color: colors.brand700 },
  danger: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
  dangerText: { fontSize: 15, fontWeight: "600", color: colors.ink700 },
});
