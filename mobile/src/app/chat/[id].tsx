import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { BarChart3, CircleCheck, ClipboardList, FileText, IndianRupee, Copy, CornerUpLeft, Flag, Hash, Pencil, Phone, Pin, PinOff, Settings, Trash2, Users, Video } from "lucide-react-native";
import { useCachedState } from "@/lib/session-cache";
import { useKeyboardInset } from "@/lib/keyboard";
import { supabase } from "@/lib/supabase";
import { useSession } from "@/providers/session";
import { usePeopleById, type Person } from "@/providers/people";
import { usePresenceState } from "@/providers/presence";
import { useActivityActions } from "@/providers/activity";
import { ActionSheet, type SheetAction } from "@/components/action-sheet";
import { ProfileSheet } from "@/components/profile-sheet";
import { Avatar, EmptyState, IconButton, Loading } from "@/components/ui";
import { PollSheet, useConversationPolls } from "@/chat/polls";
import { useMessageCards } from "@/chat/table-card";
import { ApprovalSheet, useConversationApprovals, type ApprovalKind } from "@/chat/approvals";
import { setPersonBlocked, useBlockedPeople, type ReportTarget } from "@/lib/safety";
import { ReportSheet } from "@/components/report-sheet";
import { AttendanceBar, useChannelAttendance } from "@/chat/attendance";
import { NoticeSheet } from "@/chat/attendance-notice";
import { AppFormSheet, FormsBar, getFormEntry, useChannelForms, useFormEntries, type ChannelForm } from "@/chat/app-forms";
import type { FormValues } from "@/chat/app-forms-logic";
import { Composer, type ComposerHandle } from "@/chat/composer";
import { MessageRow, type RowActions } from "@/chat/message-row";
import { useMessages, useMeta, useTyping, type Attachment, type Message, type Reaction } from "@/chat/use-conversation";
import { colors } from "@/theme";

const QUICK = ["👍", "❤️", "😂", "🎉", "🙏", "👀"];
const MAX_MB_DEFAULT = 25;
const NO_REACTIONS: Reaction[] = [];
const NO_ATTACHMENTS: Attachment[] = [];
type Receipts = Record<string, { read: string | null; delivered: string | null }>;

export default function ConversationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Conversation key={id} id={id} />;
}

function Conversation({ id }: { id: string }) {
  const { userId } = useSession();
  const { meta, error, reload } = useMeta(id, userId);
  if (error) return <EmptyState title="Conversation not available" description={error} />;
  if (!meta) return <Loading label="Opening conversation" />;
  // Deleting the chat's history starts it over.
  return <Ready key={meta.clearedAt ?? "all"} meta={meta} reloadMeta={reload} />;
}

function Ready({ meta, reloadMeta }: { meta: NonNullable<ReturnType<typeof useMeta>["meta"]>; reloadMeta: () => Promise<void> }) {
  const { userId, isAdmin, settings } = useSession();
  const { showAsRead } = useActivityActions();
  const insets = useSafeAreaInsets();
  const { width: screenW } = useWindowDimensions();
  const keyboard = useKeyboardInset(insets.bottom);
  const api = useMessages(meta.id, userId, meta.clearedAt);
  const { typingIds, notifyTyping, notifyStopped } = useTyping(meta.id, userId);
  const composer = useRef<ComposerHandle>(null);
  const [menu, setMenu] = useState<{ m: Message; at: number; actions: SheetAction[] } | null>(null);
  const menuFor = menu?.m ?? null;
  const [plusOpen, setPlusOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const polls = useConversationPolls(meta.id);
  const cards = useMessageCards(meta.id);
  const approvals = useConversationApprovals(meta.id);
  // Channel forms (e.g. the Diwakar Suite daily generation form): the bar above the messages and the "+" menu.
  const channelForms = useChannelForms(meta.id, meta.kind === "channel");
  const [fillingForm, setFillingForm] = useState<ChannelForm | null>(null);
  // Attendance from chat: my day above the messages, and a mark on each message that counted.
  const newestSaved = api.ordered.find((m) => !m.pending && !m.failed)?.id;
  const oldestAt = api.ordered[api.ordered.length - 1]?.created_at;
  const attendance = useChannelAttendance(meta.id, meta.kind === "channel", newestSaved, oldestAt);
  const [noticeOpen, setNoticeOpen] = useState(false);
  // A daily report pasted in the message box (the WhatsApp text), to fill the form from.
  const [pastedReport, setPastedReport] = useState<string | null>(null);
  // Correcting an entry in Connect: the posts the viewer may edit, and the one being edited.
  const formEntries = useFormEntries(meta.id, meta.kind === "channel", cards.version);
  const [editingEntry, setEditingEntry] = useState<{ messageId: string; values: FormValues } | null>(null);
  async function editEntry(messageId: string) {
    try {
      const entry = await getFormEntry(messageId);
      const form = channelForms.forms.find((f) => f.id === entry.formId);
      if (!form) throw new Error("This form isn't available any more.");
      setPastedReport(null);
      setEditingEntry({ messageId, values: entry.values });
      setFillingForm(form);
    } catch (e) {
      Alert.alert("Can't edit this entry", e instanceof Error ? e.message : "Please try again.");
    }
  }
  const [creating, setCreating] = useState<ApprovalKind | null>(null);
  // Report a message; block or unblock the other person (from their profile card).
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const blockedPeople = useBlockedPeople();
  const iBlocked = !!meta.otherUserId && !!blockedPeople?.includes(meta.otherUserId);
  const wasBlocked = useRef<boolean | null>(null);
  useEffect(() => {
    if (meta.kind !== "direct" || blockedPeople === null) return;
    // Blocked or unblocked while this chat is open: ask again whether I can write here.
    if (wasBlocked.current !== null && wasBlocked.current !== iBlocked) void reloadMeta();
    wasBlocked.current = iBlocked;
  }, [blockedPeople, iBlocked, meta.kind, reloadMeta]);
  const [receipts, setReceipts] = useCachedState<Receipts>(`conv-receipts:${meta.id}`, {});

  const ids = useMemo(() => {
    const s = new Set(meta.memberIds);
    for (const m of api.ordered) if (m.sender_id) s.add(m.sender_id);
    return Array.from(s);
  }, [api.ordered, meta.memberIds]);
  const people = usePeopleById(ids);
  const other = meta.otherUserId ? people.get(meta.otherUserId) : undefined;
  const presence = usePresenceState(other?.id, other?.availability);

  const title =
    meta.kind === "channel"
      ? (meta.channelName ?? "Channel")
      : meta.kind === "direct"
        ? (other?.display_name ?? "Chat") + (meta.otherUserId === userId ? " (you)" : "")
        : meta.title ||
          meta.memberIds
            .filter((x) => x !== userId)
            .map((x) => people.get(x)?.display_name?.split(" ")[0])
            .filter(Boolean)
            .slice(0, 3)
            .join(", ") ||
          "Group chat";
  const subtitle = meta.kind === "direct" ? presence.label : meta.kind === "group" ? `${meta.memberIds.length} members` : (meta.teamName ?? "");

  // Read state: mark read whenever new messages arrive while this screen is open.
  // The chat list and badges show it at once; the server is told right after.
  const newest = api.ordered[0]?.id;
  const tellRead = useRef<(() => void) | null>(null);
  useEffect(() => {
    const confirmed = showAsRead(meta.id);
    const tell = () => {
      tellRead.current = null;
      void supabase.rpc("mark_conversation_read", { p_conversation_id: meta.id }).then(confirmed, confirmed);
    };
    tellRead.current = tell;
    const t = setTimeout(tell, 300);
    return () => clearTimeout(t);
  }, [meta.id, newest, showAsRead]);
  // Left the chat before that went out: send it now.
  useEffect(() => () => tellRead.current?.(), []);

  // Sent / delivered / read ticks for my messages (direct and group chats).
  const loadReceipts = useCallback(async () => {
    if (meta.kind === "channel") return;
    const r = await supabase.rpc("get_message_receipts", { p_conversation_id: meta.id });
    const rows = r.error
      ? (await supabase.rpc("get_read_receipts", { p_conversation_id: meta.id })).data?.map((x) => ({ ...x, last_delivered_at: x.last_read_at }))
      : r.data;
    if (!rows) return; // no connection just now: keep the ticks as they are
    const next: Receipts = {};
    for (const x of rows) next[x.user_id] = { read: x.last_read_at, delivered: x.last_delivered_at };
    // Asked every few seconds: only a change redraws the ticks.
    setReceipts((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [meta.id, meta.kind, setReceipts]);
  useEffect(() => {
    void loadReceipts();
    const t = setInterval(() => void loadReceipts(), 8000);
    return () => clearInterval(t);
  }, [loadReceipts, newest]);

  const others = meta.memberIds.filter((x) => x !== userId);
  const approverChoices = others.map((x) => people.get(x)).filter((p): p is Person => !!p && p.employment_status === "active");
  const receiptFor = (m: Message): "sent" | "delivered" | "read" | null => {
    if (meta.kind === "channel" || m.sender_id !== userId || m.pending || m.failed || m.kind !== "user") return null;
    if (others.length === 0) return "read";
    const all = (k: "read" | "delivered") => others.every((u) => {
      const at = receipts[u]?.[k];
      return !!at && at >= m.created_at;
    });
    return all("read") ? "read" : all("delivered") ? "delivered" : "sent";
  };

  const maxMb = settings?.max_attachment_mb ?? MAX_MB_DEFAULT;

  const editWindow = settings?.message_edit_window_minutes ?? null;
  const menuActions = (m: Message, now: number): SheetAction[] => {
    const own = m.sender_id === userId;
    const list: SheetAction[] = [];
    if (meta.canPost) list.push({ label: "Reply", icon: <CornerUpLeft size={20} color={colors.ink600} />, onPress: () => composer.current?.reply(m) });
    if (m.body) list.push({ label: "Copy text", icon: <Copy size={20} color={colors.ink600} />, onPress: () => void Clipboard.setStringAsync(m.body) });
    if (meta.canPost && api.supportsUpgrade())
      list.push(
        m.pinned_at
          ? { label: "Unpin", icon: <PinOff size={20} color={colors.ink600} />, onPress: () => void api.pin(m.id, false).catch((e: Error) => Alert.alert("Couldn't unpin", e.message)) }
          : { label: "Pin for everyone", icon: <Pin size={20} color={colors.ink600} />, onPress: () => void api.pin(m.id, true).catch((e: Error) => Alert.alert("Couldn't pin", e.message)) },
      );
    if (own && m.body && meta.canPost && (editWindow === null || now - new Date(m.created_at).getTime() < editWindow * 60_000))
      list.push({ label: "Edit", icon: <Pencil size={20} color={colors.ink600} />, onPress: () => composer.current?.edit(m) });
    const appPost = m.sender_id === null && m.kind === "user";
    if (!own && m.sender_id && blockedPeople !== null)
      list.push({ label: "Report message", icon: <Flag size={20} color={colors.ink600} />, onPress: () => setTimeout(() => setReporting({ kind: "message", id: m.id }), 350) });
    if ((own && (settings?.allow_message_delete ?? true)) || isAdmin || (appPost && meta.canManage))
      list.push({
        label: own || appPost ? "Delete" : "Delete (moderate)",
        danger: true,
        icon: <Trash2 size={20} color={colors.danger600} />,
        onPress: () =>
          Alert.alert("Delete message?", own ? "This removes the message and its files for everyone." : appPost ? "This removes the app post for everyone in the channel. The action is recorded in the audit log." : "This removes the message for everyone and is recorded in the audit log.", [
            { text: "Cancel", style: "cancel" },
            { text: "Delete", style: "destructive", onPress: () => void api.remove(m.id, appPost).catch((e: Error) => Alert.alert("Couldn't delete", e.message)) },
          ]),
      });
    return list;
  };

  const typingLabel = (() => {
    const names = typingIds.map((u) => people.get(u)?.display_name?.split(" ")[0]).filter(Boolean);
    if (!names.length) return null;
    return names.length === 1 ? `${names[0]} is typing...` : names.length === 2 ? `${names[0]} and ${names[1]} are typing...` : "Several people are typing...";
  })();

  // The header title doesn't get squeezed by the call buttons on its own (Android), so cap its width:
  // screen minus the back arrow and, for chats, the two call buttons.
  const titleMax = screenW - 72 - (meta.kind === "channel" ? 60 : 104);
  const callTo = (media: "audio" | "video") => router.push({ pathname: "/call/[conversationId]", params: { conversationId: meta.id, media } });

  // One set of actions for every row, always running the latest version of each.
  const latest = useRef<RowActions | null>(null);
  useEffect(() => {
    latest.current = {
      openMenu: (m) => {
        const at = Date.now();
        setMenu({ m, at, actions: menuActions(m, at) });
      },
      react: (messageId, emoji) => void api.react(messageId, emoji).catch((e: Error) => Alert.alert("Reaction not saved", e.message)),
      retry: (messageId) => void api.retry(messageId).catch((e: Error) => Alert.alert("Message not sent", e.message)),
      discard: api.discard,
      editEntry: (messageId) => void editEntry(messageId),
      approvalsChanged: () => void approvals.reload(),
      pollsChanged: () => void polls.reload(),
    };
  });
  const actions = useMemo<RowActions>(
    () => ({
      openMenu: (m) => latest.current?.openMenu(m),
      react: (messageId, emoji) => latest.current?.react(messageId, emoji),
      retry: (messageId) => latest.current?.retry(messageId),
      discard: (messageId) => latest.current?.discard(messageId),
      editEntry: (messageId) => latest.current?.editEntry(messageId),
      approvalsChanged: () => latest.current?.approvalsChanged(),
      pollsChanged: () => latest.current?.pollsChanged(),
    }),
    [],
  );
  const openPlus = useCallback(() => setPlusOpen(true), []);
  const fillReport = useCallback((form: ChannelForm, report: string) => {
    setEditingEntry(null);
    setPastedReport(report);
    setFillingForm(form);
  }, []);

  return (
    // iOS: KeyboardAvoidingView. Android (edge to edge): pad by the keyboard's height ourselves.
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.white, paddingBottom: keyboard.padding }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      enabled={Platform.OS === "ios"}
      keyboardVerticalOffset={Platform.OS === "ios" ? insets.top + 44 : 0}
      onLayout={keyboard.onLayout}
    >
      <Stack.Screen
        options={{
          headerTitle: () => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${title}, show details`}
              onPress={() => {
                if (meta.kind === "direct") setProfileOpen(true);
                else if (meta.kind === "channel" && meta.channelId) router.push({ pathname: "/manage-channel/[id]", params: { id: meta.channelId } });
                else if (meta.kind === "group") router.push({ pathname: "/chat-info/[id]", params: { id: meta.id } });
              }}
              style={[st.headerTitle, { maxWidth: titleMax }]}
            >
              {meta.kind === "direct" ? (
                <Avatar name={title} path={other?.avatar_path} userId={other?.id} availability={other?.availability} showPresence size="sm" />
              ) : (
                <View style={st.headerIcon}>{meta.kind === "channel" ? <Hash size={16} color={colors.brand700} /> : <Users size={16} color={colors.brand700} />}</View>
              )}
              <View style={{ flexShrink: 1 }}>
                <Text style={st.headerName} numberOfLines={1}>{title}</Text>
                {subtitle ? <Text style={st.headerSub} numberOfLines={1}>{subtitle}</Text> : null}
              </View>
            </Pressable>
          ),
          headerRight: () =>
            meta.kind === "channel" ? (
              meta.channelId ? (
                <IconButton label="Channel settings" onPress={() => router.push({ pathname: "/manage-channel/[id]", params: { id: meta.channelId! } })}>
                  <Settings size={21} color={colors.ink600} />
                </IconButton>
              ) : null
            ) : (
              <View style={{ flexDirection: "row" }}>
                <IconButton label="Start audio call" onPress={() => callTo("audio")} disabled={!meta.canPost}>
                  <Phone size={21} color={colors.brand600} />
                </IconButton>
                <IconButton label="Start video call" onPress={() => callTo("video")} disabled={!meta.canPost}>
                  <Video size={22} color={colors.brand600} />
                </IconButton>
              </View>
            ),
        }}
      />

      {meta.canPost ? (
        <FormsBar
          forms={channelForms.forms}
          onOpen={(f) => {
            setEditingEntry(null);
            setPastedReport(null);
            setFillingForm(f);
          }}
        />
      ) : null}
      {attendance.view ? (
        <AttendanceBar
          view={attendance.view}
          canPost={meta.canPost}
          onMark={(action) => api.send({ body: action === "in" ? "Present" : "Leaving for the day", mentions: [], replyToId: null, files: [] })}
          onOpenNotice={attendance.attendance?.rules ? () => setNoticeOpen(true) : undefined}
        />
      ) : null}
      {noticeOpen && attendance.attendance?.rules ? (
        <NoticeSheet
          onClose={() => setNoticeOpen(false)}
          attendance={attendance.attendance}
          onSend={(body) => api.send({ body, mentions: [], replyToId: null, files: [] })}
          onChanged={attendance.reload}
        />
      ) : null}
      {api.status === "loading" ? (
        <Loading />
      ) : api.status === "error" ? (
        <EmptyState title="Couldn't load messages" description={api.error ?? undefined} />
      ) : (
        <FlatList
          inverted
          data={api.ordered}
          keyExtractor={(m) => m.id}
          onEndReached={() => void api.loadOlder()}
          onEndReachedThreshold={0.8}
          initialNumToRender={14}
          maxToRenderPerBatch={14}
          updateCellsBatchingPeriod={30}
          windowSize={11}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingVertical: 10 }}
          ListEmptyComponent={
            <View style={{ transform: Platform.OS === "android" ? [{ scale: -1 }] : [{ scaleY: -1 }] }}>
              <EmptyState title={meta.kind === "channel" ? `Welcome to #${title}` : "Say hello"} description={meta.kind === "direct" ? `This is the start of your conversation with ${title}.` : "Nothing here yet."} />
            </View>
          }
          renderItem={({ item, index }) => {
            const older = api.ordered[index + 1];
            const showDay = !older || new Date(older.created_at).toDateString() !== new Date(item.created_at).toDateString();
            const grouped = !!older && !showDay && older.sender_id === item.sender_id && older.kind === "user" && new Date(item.created_at).getTime() - new Date(older.created_at).getTime() < 5 * 60_000;
            const parent = item.reply_to_id ? api.messages.get(item.reply_to_id) : undefined;
            const approval = approvals.byMessage.get(item.id);
            const poll = polls.byMessage.get(item.id);
            const mark = attendance.markFor(item.id);
            return (
              <MessageRow
                m={item}
                me={userId}
                isAdmin={isAdmin}
                showDay={showDay}
                grouped={grouped}
                showSender={meta.kind !== "direct"}
                sender={item.sender_id ? people.get(item.sender_id) : undefined}
                parent={parent}
                parentName={parent?.sender_id ? people.get(parent.sender_id)?.display_name : undefined}
                reactions={api.reactions.get(item.id) ?? NO_REACTIONS}
                attachments={api.attachments.get(item.id) ?? NO_ATTACHMENTS}
                receipt={receiptFor(item)}
                attendance={mark?.label}
                attendanceLate={mark?.late}
                card={cards.byMessage.get(item.id)}
                entry={formEntries.entries.get(item.id)}
                approval={approval}
                poll={poll}
                people={approval || poll ? people : undefined}
                actions={actions}
              />
            );
          }}
        />
      )}

      {typingLabel ? <Text style={st.typing} accessibilityLiveRegion="polite">{typingLabel}</Text> : null}

      {meta.canPost ? (
        <Composer
          ref={composer}
          me={userId}
          placeholder={meta.kind === "channel" ? `Post in #${title}` : "Type a message"}
          memberIds={meta.memberIds}
          people={people}
          maxMb={maxMb}
          forms={channelForms.forms}
          hasExtras={approvals.available || polls.available || channelForms.forms.length > 0}
          keyboardOpen={keyboard.keyboardOpen}
          bottomInset={insets.bottom}
          onPlus={openPlus}
          onFillReport={fillReport}
          send={api.send}
          edit={api.edit}
          notifyTyping={notifyTyping}
          notifyStopped={notifyStopped}
        />
      ) : (
        <View style={[st.readOnly, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <Text style={st.readOnlyText}>
            {iBlocked ? `You blocked ${other?.display_name ?? "this person"}.` : meta.kind === "direct" ? "You can't send messages in this chat right now." : "You can read this conversation but not post in it."}
          </Text>
          {iBlocked ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => void setPersonBlocked(meta.otherUserId!, false).catch((e: Error) => Alert.alert("Couldn't unblock", e.message))}
              style={st.unblock}
            >
              <Text style={st.unblockText}>Unblock</Text>
            </Pressable>
          ) : null}
        </View>
      )}

      <ActionSheet
        visible={!!menuFor}
        onClose={() => setMenu(null)}
        header={
          menuFor && meta.canPost ? (
            <View style={st.quickRow}>
              {QUICK.map((e) => (
                <Pressable
                  key={e}
                  accessibilityRole="button"
                  accessibilityLabel={`React with ${e}`}
                  onPress={() => {
                    const target = menuFor;
                    setMenu(null);
                    void api.react(target.id, e).catch((err: Error) => Alert.alert("Reaction not saved", err.message));
                  }}
                  style={st.quick}
                >
                  <Text style={{ fontSize: 26 }}>{e}</Text>
                </Pressable>
              ))}
            </View>
          ) : null
        }
        actions={menu?.actions ?? []}
      />
      <ActionSheet
        visible={plusOpen}
        onClose={() => setPlusOpen(false)}
        actions={[
          ...(approvals.available
            ? [
                { label: "Request approval", hint: "Approve / reject", icon: <CircleCheck size={20} color={colors.ink600} />, onPress: () => setTimeout(() => setCreating("general"), 350) },
                { label: "Share a bill", hint: "Amount, GST, photo", icon: <IndianRupee size={20} color={colors.ink600} />, onPress: () => setTimeout(() => setCreating("bill"), 350) },
                { label: "Share a document", hint: "Optional sign-off", icon: <FileText size={20} color={colors.ink600} />, onPress: () => setTimeout(() => setCreating("document"), 350) },
              ]
            : []),
          ...(polls.available ? [{ label: "Create a poll", hint: "Vote, live results", icon: <BarChart3 size={20} color={colors.ink600} />, onPress: () => setTimeout(() => setPollOpen(true), 350) }] : []),
          ...channelForms.forms.map((f) => ({ label: `Fill ${f.name}`, hint: f.description ?? "Form", icon: <ClipboardList size={20} color={colors.ink600} />, onPress: () => setTimeout(() => {
            setEditingEntry(null);
            setPastedReport(null);
            setFillingForm(f);
          }, 350) })),
        ]}
      />
      {profileOpen && meta.otherUserId ? <ProfileSheet userId={meta.otherUserId} onClose={() => setProfileOpen(false)} /> : null}
      <ReportSheet target={reporting} onClose={() => setReporting(null)} />
      <ApprovalSheet
        visible={creating !== null}
        onClose={() => setCreating(null)}
        initialKind={creating ?? "general"}
        members={approverChoices}
        maxBytes={maxMb * 1024 * 1024}
        send={api.send}
        onCreated={() => void approvals.reload()}
      />
      <PollSheet visible={pollOpen} onClose={() => setPollOpen(false)} conversationId={meta.id} me={userId} onCreated={() => void polls.reload()} />
      <AppFormSheet
        form={fillingForm}
        pastedText={pastedReport}
        edit={editingEntry}
        onClose={() => {
          setFillingForm(null);
          setPastedReport(null);
          setEditingEntry(null);
          void formEntries.reload();
        }}
      />
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  headerTitle: { flexDirection: "row", alignItems: "center", gap: 10, maxWidth: 220 },
  headerIcon: { width: 32, height: 32, borderRadius: 10, backgroundColor: colors.brand50, alignItems: "center", justifyContent: "center" },
  headerName: { fontSize: 16, fontWeight: "700", color: colors.ink900 },
  headerSub: { fontSize: 12, color: colors.ink500 },
  typing: { fontSize: 12, color: colors.ink500, fontStyle: "italic", paddingHorizontal: 16, paddingBottom: 4 },
  readOnly: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12, alignItems: "center" },
  readOnlyText: { fontSize: 13, color: colors.ink500 },
  unblock: { marginTop: 6, minHeight: 36, justifyContent: "center", paddingHorizontal: 16 },
  unblockText: { fontSize: 14, fontWeight: "700", color: colors.brand700 },
  quickRow: { flexDirection: "row", justifyContent: "space-around", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line, marginBottom: 4 },
  quick: { width: 46, height: 46, alignItems: "center", justifyContent: "center", borderRadius: 23, backgroundColor: colors.canvas },
});
