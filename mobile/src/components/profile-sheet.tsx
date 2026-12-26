import { useEffect, useState } from "react";
import { Alert, Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { Ban, Briefcase, Flag, Mail, MapPin, MessageSquare, Phone, Video } from "lucide-react-native";
import type { RpcRow } from "@/lib/database.types";
import { relativeTime } from "@/lib/format";
import { setPersonBlocked, useBlockedPeople } from "@/lib/safety";
import { knownDirectChat, openChat } from "@/lib/open-chat";
import { onSessionCacheCleared } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import { useSession } from "@/providers/session";
import { usePeopleById } from "@/providers/people";
import { usePresenceState } from "@/providers/presence";
import { colors } from "@/theme";
import { PresenceIcon } from "./presence-icon";
import { ReportSheet } from "./report-sheet";
import { Avatar } from "./ui";

type Directory = RpcRow<"search_directory">;
const cache = new Map<string, Directory | null>();
onSessionCacheCleared(() => cache.clear());

/** Department, contact details and role come from the directory (same visibility rules as the People tab). */
async function loadDirectory(id: string, name: string) {
  if (cache.has(id)) return cache.get(id) ?? null;
  const { data } = await supabase.rpc("search_directory", { p_query: name, p_limit: 25 });
  const row = (data ?? []).find((r) => r.id === id) ?? null;
  cache.set(id, row);
  return row;
}

/**
 * Profile card for a colleague (same content as the website's): photo, presence, status
 * message, title and department, contact details, and Chat / video / audio buttons.
 */
export function ProfileSheet({ userId, onClose }: { userId: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { userId: me } = useSession();
  const person = usePeopleById([userId]).get(userId);
  const presence = usePresenceState(userId, person?.availability);
  const [dir, setDir] = useState<Directory | null>(() => cache.get(userId) ?? null);
  const [busy, setBusy] = useState(false);
  const isMe = userId === me;
  const blockedPeople = useBlockedPeople();
  const isBlocked = !!blockedPeople?.includes(userId);
  const [reporting, setReporting] = useState(false);

  useEffect(() => {
    if (!person) return;
    let live = true;
    void loadDirectory(userId, person.display_name).then((d) => live && setDir(d));
    return () => {
      live = false;
    };
  }, [person, userId]);

  async function open(target: "chat" | "audio" | "video") {
    let id = knownDirectChat(userId);
    if (!id) {
      setBusy(true);
      const { data, error } = await supabase.rpc("get_or_create_direct_conversation", { p_other_user: userId });
      setBusy(false);
      if (error || !data) return Alert.alert("Couldn't open a chat", friendlyError(error));
      id = data;
    }
    onClose();
    if (target === "chat") openChat(id);
    else router.push({ pathname: "/call/[conversationId]", params: { conversationId: id, media: target } });
  }

  const name = person?.display_name ?? dir?.display_name ?? "Colleague";
  const title = person?.title ?? dir?.title;
  const changeBlock = (on: boolean) => void setPersonBlocked(userId, on).catch((e: Error) => Alert.alert(on ? "Couldn't block" : "Couldn't unblock", e.message));
  const askBlock = () =>
    Alert.alert(`Block ${name}?`, "You won't be able to message or call each other one to one. They aren't told. Group chats and channels stay the same. You can unblock them here at any time.", [
      { text: "Cancel", style: "cancel" },
      { text: "Block", style: "destructive", onPress: () => changeBlock(true) },
    ]);
  const status = presence.online ? presence.label : `Offline${person?.last_seen_at ? ` · last seen ${relativeTime(person.last_seen_at)}` : ""}`;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={st.backdrop} onPress={onClose} accessibilityLabel="Close profile" />
      <View style={[st.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]} accessibilityViewIsModal>
        <View style={st.grabber} />
        <View style={st.head}>
          <Avatar name={name} path={person?.avatar_path} userId={userId} availability={person?.availability} showPresence size="lg" />
          <View style={{ flex: 1 }}>
            <Text style={st.name} numberOfLines={2} accessibilityRole="header">
              {name}
            </Text>
            {title ? <Text style={st.title} numberOfLines={1}>{title}</Text> : null}
            {dir?.department_name ? <Text style={st.dept} numberOfLines={1}>{dir.department_name}</Text> : null}
          </View>
        </View>
        <View style={st.status}>
          <PresenceIcon kind={presence.kind} size={14} />
          <Text style={st.statusText} numberOfLines={1}>{status}</Text>
        </View>
        {person?.status_message ? <Text style={st.message}>“{person.status_message}”</Text> : null}
        <View style={st.rows}>
          {dir?.email ? (
            <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(`mailto:${dir.email}`)} style={st.row}>
              <Mail size={18} color={colors.ink400} />
              <Text style={st.link} numberOfLines={1}>{dir.email}</Text>
            </Pressable>
          ) : null}
          {dir?.phone ? (
            <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(`tel:${dir.phone!.replace(/[^\d+]/g, "")}`)} style={st.row}>
              <Phone size={18} color={colors.ink400} />
              <Text style={st.link}>{dir.phone}</Text>
            </Pressable>
          ) : null}
          {dir?.work_location ? (
            <View style={st.row}>
              <MapPin size={18} color={colors.ink400} />
              <Text style={st.plain}>{dir.work_location}</Text>
            </View>
          ) : null}
          {dir?.role && dir.role !== "employee" ? (
            <View style={st.row}>
              <Briefcase size={18} color={colors.ink400} />
              <Text style={[st.plain, { textTransform: "capitalize" }]}>{dir.role}</Text>
            </View>
          ) : null}
        </View>
        {isMe ? null : (
          <View style={st.actions}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void open("chat")} style={[st.chat, busy && { opacity: 0.6 }]}>
              <MessageSquare size={18} color={colors.white} />
              <Text style={st.chatText}>Chat</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Video call ${name}`} disabled={busy} onPress={() => void open("video")} style={st.icon}>
              <Video size={20} color={colors.ink700} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Audio call ${name}`} disabled={busy} onPress={() => void open("audio")} style={st.icon}>
              <Phone size={20} color={colors.ink700} />
            </Pressable>
          </View>
        )}
        {isMe || blockedPeople === null ? null : (
          <View style={st.safety}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Report ${name}`} onPress={() => setReporting(true)} style={st.safetyButton}>
              <Flag size={16} color={colors.ink600} />
              <Text style={st.safetyText}>Report</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`${isBlocked ? "Unblock" : "Block"} ${name}`} onPress={() => (isBlocked ? changeBlock(false) : askBlock())} style={st.safetyButton}>
              <Ban size={16} color={isBlocked ? colors.ink600 : colors.danger600} />
              <Text style={[st.safetyText, !isBlocked && { color: colors.danger600 }]}>{isBlocked ? "Unblock" : "Block"}</Text>
            </Pressable>
          </View>
        )}
        <ReportSheet target={reporting ? { kind: "person", id: userId, name } : null} onClose={() => setReporting(false)} />
      </View>
    </Modal>
  );
}

const st = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(14,20,34,0.4)" },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 20, paddingTop: 8, gap: 12 },
  grabber: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: colors.ink200, marginBottom: 4 },
  head: { flexDirection: "row", alignItems: "center", gap: 14 },
  name: { fontSize: 19, fontWeight: "700", color: colors.ink900 },
  title: { fontSize: 14, color: colors.ink600 },
  dept: { fontSize: 13, color: colors.ink500 },
  status: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.canvas, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  statusText: { flex: 1, fontSize: 15, fontWeight: "500", color: colors.ink800 },
  message: { fontSize: 14, fontStyle: "italic", color: colors.ink600 },
  rows: { gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8 },
  link: { flex: 1, fontSize: 15, color: colors.brand700 },
  plain: { flex: 1, fontSize: 15, color: colors.ink700 },
  actions: { flexDirection: "row", gap: 10, paddingTop: 4 },
  chat: { flex: 1, height: 46, borderRadius: 12, backgroundColor: colors.brand600, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  chatText: { color: colors.white, fontSize: 16, fontWeight: "700" },
  safety: { flexDirection: "row", gap: 10 },
  safetyButton: { flex: 1, height: 44, borderRadius: 12, borderWidth: 1, borderColor: colors.line, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  safetyText: { fontSize: 14, fontWeight: "600", color: colors.ink700 },
  icon: { width: 46, height: 46, borderRadius: 12, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
});
