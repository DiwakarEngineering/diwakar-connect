"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { MessageSquareOff, PencilLine } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { usePeopleById } from "@/components/providers/people-provider";
import { useActivityActions } from "@/components/providers/activity-provider";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { useCachedState } from "@/lib/session-cache";
import { callsAvailable, useActiveCall, useCallConfig } from "@/components/calls/use-call-config";
import { useConversationMeta } from "./use-conversation-meta";
import { useMessages } from "./use-messages";
import { useTyping } from "./use-typing";
import { ConversationHeader } from "./conversation-header";
import { MessageList, type MessagePermissions } from "./message-list";
import { Composer } from "./composer";
import { loadWhenIdle, WhenOpened } from "@/components/ui/lazy";
import type { Attachment, ConversationMeta, Message } from "./types";
import { useConversationApprovals, type ApprovalKind } from "@/components/approvals/approvals";
import { ApprovalCard } from "@/components/approvals/approval-card";
import { useConversationPolls } from "@/components/polls/polls";
import { PollCard } from "@/components/polls/poll-card";
import { useMessageCards } from "@/components/cards/message-cards";
import { TableCardView } from "@/components/cards/table-card";
import { getFormEntry, useChannelForms, useFormEntries, type ChannelForm } from "@/components/forms/use-channel-forms";
import type { FormValues } from "@/lib/app-forms";
import { FormsBar } from "@/components/forms/forms-bar";
import { BlockedNotice } from "@/components/safety/blocked-notice";
import { AttendanceBar } from "@/components/attendance/attendance-bar";
import { useChannelAttendance } from "@/components/attendance/use-channel-attendance";

// Panels and dialogs aren't needed to read or send a message, so their code comes
// after the chat is on screen (when the browser is idle, or at the first click).
const loaders = {
  thread: () => import("./thread-panel").then((m) => m.ThreadPanel),
  details: () => import("./details-panel").then((m) => m.DetailsPanel),
  members: () => import("./members-panel").then((m) => m.MembersPanel),
  search: () => import("./search-panel").then((m) => m.SearchPanel),
  files: () => import("./files-panel").then((m) => m.FilesPanel),
  pinned: () => import("./pinned-panel").then((m) => m.PinnedPanel),
  forward: () => import("./forward-dialog").then((m) => m.ForwardDialog),
  addPeople: () => import("./add-people-dialog").then((m) => m.AddPeopleDialog),
  approval: () => import("@/components/approvals/approval-dialog").then((m) => m.ApprovalDialog),
  poll: () => import("@/components/polls/poll-dialog").then((m) => m.PollDialog),
  form: () => import("@/components/forms/app-form-dialog").then((m) => m.AppFormDialog),
  report: () => import("@/components/safety/report-dialog").then((m) => m.ReportDialog),
  notice: () => import("@/components/attendance/notice-dialog").then((m) => m.NoticeDialog),
  attendance: () => import("@/components/attendance/attendance-dialog").then((m) => m.AttendanceDialog),
};
const ThreadPanel = dynamic(loaders.thread, { ssr: false });
const DetailsPanel = dynamic(loaders.details, { ssr: false });
const MembersPanel = dynamic(loaders.members, { ssr: false });
const SearchPanel = dynamic(loaders.search, { ssr: false });
const FilesPanel = dynamic(loaders.files, { ssr: false });
const PinnedPanel = dynamic(loaders.pinned, { ssr: false });
const ForwardDialog = dynamic(loaders.forward, { ssr: false });
const AddPeopleDialog = dynamic(loaders.addPeople, { ssr: false });
const ApprovalDialog = dynamic(loaders.approval, { ssr: false });
const PollDialog = dynamic(loaders.poll, { ssr: false });
const AppFormDialog = dynamic(loaders.form, { ssr: false });
const ReportDialog = dynamic(loaders.report, { ssr: false });
const AttendanceDialog = dynamic(loaders.attendance, { ssr: false });
const NoticeDialog = dynamic(loaders.notice, { ssr: false });

type Panel =
  | { type: "thread"; rootId: string }
  | { type: "details" }
  | { type: "members" }
  | { type: "search" }
  | { type: "files" }
  | { type: "pinned" }
  | null;
type Receipt = { read: string | null; delivered: string | null };
const NO_RECEIPTS = new Map<string, Receipt>();

/** A full conversation (direct, group or channel): header, history, composer and side panels. */
export function ConversationView(props: { conversationId: string; backHref: string }) {
  return <OpenConversation key={props.conversationId} {...props} />;
}

function OpenConversation({ conversationId, backHref }: { conversationId: string; backHref: string }) {
  const { state, reload: reloadMeta, patch } = useConversationMeta(conversationId);

  if (state.status === "loading") return <LoadingState label="Opening conversation" className="h-full" />;
  if (state.status === "error") return <ErrorState message={state.message} onRetry={() => void reloadMeta()} className="h-full" />;
  if (state.status === "not-found") {
    return (
      <EmptyState
        icon={<MessageSquareOff className="h-5 w-5" aria-hidden="true" />}
        title="Conversation not available"
        description="It may have been removed, or you're not a member."
        className="h-full"
      />
    );
  }
  return <ReadyConversation key={conversationId} meta={state.meta} backHref={backHref} reloadMeta={reloadMeta} patchMeta={patch} />;
}

function ReadyConversation({
  meta,
  backHref,
  reloadMeta,
  patchMeta,
}: {
  meta: ConversationMeta;
  backHref: string;
  reloadMeta: () => Promise<void>;
  patchMeta: ReturnType<typeof useConversationMeta>["patch"];
}) {
  const router = useRouter();
  const { session, isAdmin } = useSession();
  const { refresh: refreshActivity, showAsRead } = useActivityActions();
  const { push } = useToast();
  const me = session.userId;
  const api = useMessages(meta.id, meta.clearedAt);
  // These stay the same from one message to the next, so rows aren't redrawn for them.
  const { edit, toggleReaction, setPinned } = api;
  const { typingUserIds, notifyTyping, notifyStopped } = useTyping(meta.id, me);
  const callConfig = useCallConfig();
  const activeCall = useActiveCall(meta.id);
  const [panel, setPanel] = useState<Panel>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Message | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState(meta.groupTitle ?? "");
  const [receipts, setReceipts] = useCachedState<Map<string, Receipt>>(`receipts:${meta.id}`, NO_RECEIPTS);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [addPeopleOpen, setAddPeopleOpen] = useState(false);
  const supabase = getSupabaseBrowserClient();

  const senderIds = useMemo(() => {
    const ids = new Set(meta.memberIds);
    for (const m of api.store.messages.values()) {
      if (m.sender_id) ids.add(m.sender_id);
      for (const id of m.mentions) ids.add(id);
    }
    for (const list of api.store.reactions.values()) for (const r of list) ids.add(r.user_id);
    return Array.from(ids);
  }, [api.store.messages, api.store.reactions, meta.memberIds]);
  const people = usePeopleById(senderIds);

  // --- Read state -----------------------------------------------------------
  const lastId = api.store.timeline[api.store.timeline.length - 1];
  const markTimer = useRef<number | null>(null);
  useEffect(() => {
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      if (markTimer.current !== null) window.clearTimeout(markTimer.current);
      // The badges clear at once; the server is told a moment later.
      const settled = showAsRead(meta.id);
      markTimer.current = window.setTimeout(async () => {
        await supabase.rpc("mark_conversation_read", { p_conversation_id: meta.id });
        settled();
        refreshActivity();
      }, 600);
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [lastId, meta.id, refreshActivity, showAsRead, supabase]);

  // "Seen" markers for direct and group chats.
  const loadReceipts = useCallback(async () => {
    if (meta.kind === "channel") return;
    const { data } = await supabase.rpc("get_message_receipts", { p_conversation_id: meta.id });
    if (!data) return;
    setReceipts((prev) => {
      const same = prev.size === data.length && data.every((r) => prev.get(r.user_id)?.read === r.last_read_at && prev.get(r.user_id)?.delivered === r.last_delivered_at);
      return same ? prev : new Map(data.map((r) => [r.user_id, { read: r.last_read_at, delivered: r.last_delivered_at }]));
    });
  }, [meta.id, meta.kind, setReceipts, supabase]);
  useEffect(() => {
    void loadReceipts();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadReceipts();
    }, 8_000);
    return () => window.clearInterval(id);
  }, [loadReceipts, lastId]);

  const lastOwnId = useMemo(() => {
    for (let i = api.store.timeline.length - 1; i >= 0; i--) {
      const m = api.store.messages.get(api.store.timeline[i]!);
      if (m && m.sender_id === me && m.kind === "user" && !m.pending && !m.failed) return m.id;
    }
    return null;
  }, [api.store.messages, api.store.timeline, me]);

  const seenLabelFor = useCallback(
    (m: Message) => {
      if (m.id !== lastOwnId || meta.kind === "channel") return null;
      const readers = Array.from(receipts.entries())
        .filter(([, r]) => !!r.read && r.read >= m.created_at)
        .map(([uid]) => uid);
      if (readers.length === 0) return null;
      if (meta.kind === "direct") return "Seen";
      const names = readers.map((uid) => people.get(uid)?.display_name?.split(" ")[0]).filter(Boolean);
      return `Seen by ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}`;
    },
    [lastOwnId, meta.kind, people, receipts],
  );

  // Sent / delivered / read: "read" once every other member has read it,
  // "delivered" once every other member's device has received it.
  const otherMemberIds = useMemo(() => meta.memberIds.filter((id) => id !== me), [me, meta.memberIds]);

  // Approvals, bills and documents: cards in the chat, created from the composer's "+" menu.
  const approvals = useConversationApprovals(meta.id);
  const polls = useConversationPolls(meta.id);
  const cards = useMessageCards(meta.id);
  const appNameFor = useCallback((m: Message) => cards.byMessage.get(m.id)?.source, [cards]);
  const [pollOpen, setPollOpen] = useState(false);
  // Channel forms (e.g. the Diwakar Suite daily generation form): the bar above the messages and the "+" menu.
  const channelForms = useChannelForms(meta.id, meta.kind === "channel");
  const [fillingForm, setFillingForm] = useState<ChannelForm | null>(null);
  // Attendance from chat: my day above the messages, and a mark on each message that counted.
  const newestSaved = useMemo(() => {
    for (let i = api.store.timeline.length - 1; i >= 0; i--) {
      const m = api.store.messages.get(api.store.timeline[i]!);
      if (m && !m.pending && !m.failed) return m.id;
    }
    return undefined;
  }, [api.store.messages, api.store.timeline]);
  const oldestAt = api.store.timeline.length ? api.store.messages.get(api.store.timeline[0]!)?.created_at : undefined;
  const attendance = useChannelAttendance(meta.id, meta.kind === "channel", newestSaved, oldestAt);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [reporting, setReporting] = useState<Message | null>(null);
  // A daily report pasted in the message box, to fill the form from.
  const [pastedReport, setPastedReport] = useState<string | null>(null);
  // Correcting an entry in Connect: the posts the viewer may edit, and the one being edited.
  const formEntries = useFormEntries(meta.id, meta.kind === "channel", cards.byMessage);
  const [editingEntry, setEditingEntry] = useState<{ messageId: string; values: FormValues } | null>(null);
  const editEntry = useCallback(
    async (messageId: string) => {
      try {
        const entry = await getFormEntry(messageId);
        const form = channelForms.forms.find((f) => f.id === entry.formId);
        if (!form) throw new Error("This form isn't available any more.");
        setPastedReport(null);
        setEditingEntry({ messageId, values: entry.values });
        setFillingForm(form);
      } catch (e) {
        push({ tone: "error", title: "Can't edit this entry", description: e instanceof Error ? e.message : undefined });
      }
    },
    [channelForms.forms, push],
  );
  const [creating, setCreating] = useState<ApprovalKind | null>(null);
  const approverChoices = useMemo(() => otherMemberIds.map((id) => people.get(id)).filter((p): p is NonNullable<typeof p> => !!p && p.employment_status === "active"), [otherMemberIds, people]);
  const cardFor = useCallback(
    (m: Message, attachments: Attachment[]) => {
      if (m.deleted_at) return null;
      const tc = cards.byMessage.get(m.id);
      const entry = formEntries.entries.get(m.id);
      const editButton = entry ? (
        <Button size="sm" variant="subtle" className="mt-2" onClick={() => void editEntry(m.id)}>
          <PencilLine className="h-4 w-4" aria-hidden="true" /> Edit entry
          {entry.editCount > 0 ? <span className="font-normal text-ink-500">· corrected {entry.editCount === 1 ? "once" : `${entry.editCount} times`}</span> : null}
        </Button>
      ) : null;
      if (tc)
        return (
          <>
            <TableCardView card={tc.payload} source={tc.source} intro={m.body} />
            {editButton}
          </>
        );
      if (editButton) return editButton;
      const poll = polls.byMessage.get(m.id);
      if (poll) return <PollCard poll={poll} me={me} isAdmin={isAdmin} people={people} onChanged={() => void polls.reload()} />;
      const a = approvals.byMessage.get(m.id);
      return a ? <ApprovalCard approval={a} me={me} people={people} attachments={attachments} onChanged={() => void approvals.reload()} /> : null;
    },
    [approvals, cards, editEntry, formEntries.entries, isAdmin, me, people, polls],
  );
  const receiptFor = useCallback(
    (m: Message): "sent" | "delivered" | "read" | null => {
      if (meta.kind === "channel" || m.sender_id !== me || m.kind !== "user" || m.pending || m.failed) return null;
      if (otherMemberIds.length === 0) return "read";
      const all = (pick: (r: Receipt) => string | null) =>
        otherMemberIds.every((uid) => {
          const r = receipts.get(uid);
          const at = r ? pick(r) : null;
          return !!at && at >= m.created_at;
        });
      if (all((r) => r.read)) return "read";
      if (all((r) => r.delivered)) return "delivered";
      return "sent";
    },
    [me, meta.kind, otherMemberIds, receipts],
  );

  // --- Permissions (mirrors database rules; the database is authoritative) ---
  const settings = session.settings;
  // Team owners can delete posts made by other apps (e.g. the Diwakar Suite report) in their channels.
  const canManageApps = meta.kind === "channel" && meta.canManage;
  const permissions = useMemo<MessagePermissions>(
    () => ({
      canEdit: (m) =>
        m.sender_id === me &&
        m.kind === "user" &&
        !m.deleted_at &&
        !m.pending &&
        !m.failed &&
        meta.canPost &&
        (settings.message_edit_window_minutes === null ||
          Date.now() - new Date(m.created_at).getTime() < settings.message_edit_window_minutes * 60_000),
      canDelete: (m) =>
        m.kind === "user" &&
        !m.deleted_at &&
        !m.pending &&
        !m.failed &&
        ((m.sender_id === me && (settings.allow_message_delete || isAdmin)) || (m.sender_id !== me && isAdmin) || (m.sender_id === null && canManageApps)),
      canReact: meta.canPost,
    }),
    [canManageApps, isAdmin, me, meta.canPost, settings.allow_message_delete, settings.message_edit_window_minutes],
  );

  const mentionCandidates = useMemo(
    () =>
      meta.memberIds
        .filter((id) => id !== me)
        .map((id) => people.get(id))
        .filter((p): p is NonNullable<typeof p> => !!p && p.employment_status === "active"),
    [me, meta.memberIds, people],
  );

  const typingLabel = useMemo(() => {
    const names = typingUserIds.map((id) => people.get(id)?.display_name?.split(" ")[0]).filter(Boolean);
    if (names.length === 0) return null;
    if (names.length === 1) return `${names[0]} is typing...`;
    if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
    return "Several people are typing...";
  }, [people, typingUserIds]);

  useEffect(() => loadWhenIdle(Object.values(loaders)), []);

  // --- Actions --------------------------------------------------------------
  const onSaveEdit = useCallback(
    async (m: Message, body: string) => {
      const mentions = m.mentions.filter((id) => {
        const name = people.get(id)?.display_name;
        return !!name && body.includes(`@${name}`);
      });
      try {
        await edit(m.id, body, mentions);
        return true;
      } catch (e) {
        push({ tone: "error", title: "Couldn't edit message", description: e instanceof Error ? e.message : undefined });
        return false;
      }
    },
    [edit, people, push],
  );

  const onReact = useCallback(
    (m: Message, emoji: string) => {
      toggleReaction(m.id, emoji).catch((e: unknown) =>
        push({ tone: "error", title: "Reaction not saved", description: e instanceof Error ? e.message : undefined }),
      );
    },
    [push, toggleReaction],
  );

  const onCopy = useCallback(
    (m: Message) => {
      // navigator.clipboard only exists on HTTPS/localhost; fall back for LAN addresses.
      const write = navigator.clipboard
        ? navigator.clipboard.writeText(m.body)
        : new Promise<void>((resolve, reject) => {
            const el = document.createElement("textarea");
            el.value = m.body;
            el.style.position = "fixed";
            el.style.opacity = "0";
            document.body.appendChild(el);
            el.select();
            const ok = document.execCommand("copy");
            el.remove();
            if (ok) resolve();
            else reject(new Error("copy failed"));
          });
      void write
        .then(() => push({ tone: "success", title: "Copied to clipboard" }))
        .catch(() => push({ tone: "error", title: "Couldn't copy" }));
    },
    [push],
  );

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await api.remove(pendingDelete.id);
      setPendingDelete(null);
    } catch (e) {
      push({ tone: "error", title: "Couldn't delete message", description: e instanceof Error ? e.message : undefined });
    } finally {
      setDeleting(false);
    }
  }

  async function togglePref(kind: "pin" | "mute" | "favorite") {
    const field = kind === "pin" ? "isPinned" : kind === "mute" ? "isMuted" : "isFavorite";
    const param = kind === "pin" ? "p_is_pinned" : kind === "mute" ? "p_is_muted" : "p_is_favorite";
    const next = !meta[field];
    patchMeta({ [field]: next });
    const { error } = await supabase.rpc("set_conversation_preferences", { p_conversation_id: meta.id, [param]: next });
    if (error) {
      patchMeta({ [field]: !next });
      push({ tone: "error", title: "Couldn't update conversation", description: friendlyError(error) });
      return;
    }
    refreshActivity();
    const titles = {
      pin: next ? "Pinned to top" : "Unpinned",
      mute: next ? "Muted" : "Unmuted",
      favorite: next ? "Added to favorites" : "Removed from favorites",
    };
    push({ tone: "success", title: titles[kind] });
  }

  async function setArchived(on: boolean) {
    patchMeta({ isArchived: on });
    const { error } = await supabase.rpc("archive_conversations", { p_conversation_ids: [meta.id], p_archived: on });
    if (error) {
      patchMeta({ isArchived: !on });
      push({ tone: "error", title: on ? "Couldn't archive" : "Couldn't unarchive", description: friendlyError(error) });
      return;
    }
    refreshActivity();
    push({
      tone: "success",
      title: on ? `${meta.title} archived` : `${meta.title} is back in your list`,
      description: on ? "Only in your list. Find it under Archived." : undefined,
      action: on ? { label: "Undo", onClick: () => void setArchived(false) } : undefined,
    });
  }

  const onPin = useCallback(
    (m: Message, pinned: boolean) => {
      setPinned(m.id, pinned)
        .then(() => push({ tone: "success", title: pinned ? "Message pinned for everyone" : "Message unpinned" }))
        .catch((e: unknown) => push({ tone: "error", title: "Pin not saved", description: e instanceof Error ? e.message : undefined }));
    },
    [push, setPinned],
  );

  const onOpenThread = useCallback((m: Message) => setPanel({ type: "thread", rootId: m.id }), []);

  const jumpTo = useCallback((id: string) => {
    setHighlightedId(id);
    document.getElementById(`m-${id}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    window.setTimeout(() => setHighlightedId(null), 2500);
  }, []);

  async function confirmClearHistory() {
    setClearing(true);
    const { data, error } = await supabase.rpc("clear_conversation_history", { p_conversation_id: meta.id });
    setClearing(false);
    if (error) {
      push({ tone: "error", title: "Couldn't clear chat history", description: friendlyError(error) });
      return;
    }
    setClearOpen(false);
    setPanel(null);
    setReplyTo(null);
    patchMeta({ clearedAt: data });
    refreshActivity();
    push({ tone: "success", title: "Chat history cleared" });
  }

  async function saveRename() {
    const title = renameValue.trim() || null;
    const { error } = await supabase.from("conversations").update({ title }).eq("id", meta.id);
    if (error) {
      push({ tone: "error", title: "Couldn't rename group", description: friendlyError(error) });
      return;
    }
    patchMeta({ groupTitle: title });
    setRenameOpen(false);
    refreshActivity();
  }

  const replyTarget = replyTo
    ? { message: replyTo, senderName: (replyTo.sender_id && people.get(replyTo.sender_id)?.display_name) || "Unknown" }
    : null;

  const archived = meta.kind === "channel" && (!!meta.channel?.archived_at || !!meta.team?.archived_at);
  const disabledReason = meta.canPost
    ? null
    : archived
      ? "This channel is archived. You can read the history but not post."
      : meta.kind === "direct" && meta.otherUserId
        ? <BlockedNotice userId={meta.otherUserId} name={people.get(meta.otherUserId)?.display_name ?? "this person"} onUnblocked={() => void reloadMeta()} />
        : "You can't post in this conversation.";

  const isChannel = meta.kind === "channel";
  const other = meta.otherUserId ? people.get(meta.otherUserId) : undefined;

  return (
    <div className="flex h-full min-h-0">
      <section className="flex min-w-0 flex-1 flex-col bg-white" aria-label={meta.title}>
        <ConversationHeader
          meta={meta}
          other={other}
          backHref={backHref}
          activePanel={panel?.type ?? null}
          callsAvailable={callsAvailable(callConfig)}
          activeCall={!!activeCall}
          onTogglePanel={(p) => setPanel((cur) => (cur?.type === p ? null : { type: p }))}
          onTogglePin={() => void togglePref("pin")}
          onToggleFavorite={() => void togglePref("favorite")}
          onAddPeople={meta.kind === "direct" && meta.canPost && meta.otherUserId !== me ? () => setAddPeopleOpen(true) : undefined}
          onToggleMute={() => void togglePref("mute")}
          onToggleArchive={() => void setArchived(!meta.isArchived)}
          onRename={() => {
            setRenameValue(meta.groupTitle ?? "");
            setRenameOpen(true);
          }}
          onClearHistory={() => setClearOpen(true)}
        />
        {meta.canPost ? (
          <FormsBar
            forms={channelForms.forms}
            onOpen={(f) => {
              setPastedReport(null);
              setEditingEntry(null);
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
            onOpenRegister={attendance.attendance?.can_manage ? () => setRegisterOpen(true) : undefined}
          />
        ) : null}
        <MessageList
          api={api}
          attendanceFor={attendance.attendance ? attendance.markFor : undefined}
          onReport={setReporting}
          people={people}
          me={me}
          permissions={permissions}
          emptyTitle={isChannel ? `Welcome to #${meta.title}` : "Say hello"}
          emptyDescription={
            isChannel
              ? meta.channel?.description || "Start the conversation for your team."
              : meta.kind === "direct"
                ? `This is the start of your conversation with ${meta.title}.`
                : "This is the start of the group chat."
          }
          seenLabelFor={seenLabelFor}
          receiptFor={receiptFor}
          highlightedId={highlightedId}
          typingLabel={typingLabel}
          onReply={meta.canPost ? setReplyTo : undefined}
          onOpenThread={onOpenThread}
          onSaveEdit={onSaveEdit}
          onDelete={setPendingDelete}
          onReact={onReact}
          onCopy={onCopy}
          onPin={meta.canPost ? onPin : undefined}
          onForward={setForwarding}
          cardFor={cardFor}
          appNameFor={appNameFor}
        />
        <Composer
          placeholder={isChannel ? `Post in #${meta.title}` : `Message ${meta.title}`}
          disabledReason={disabledReason}
          mentionCandidates={mentionCandidates}
          maxAttachmentMb={settings.max_attachment_mb}
          replyTo={replyTarget}
          onCancelReply={() => setReplyTo(null)}
          onSend={api.send}
          onTyping={notifyTyping}
          onStopTyping={notifyStopped}
          onCreate={meta.canPost && approvals.available ? setCreating : undefined}
          onCreatePoll={meta.canPost && polls.available ? () => setPollOpen(true) : undefined}
          forms={meta.canPost ? channelForms.forms : undefined}
          onOpenForm={(id) => {
            setPastedReport(null);
            setEditingEntry(null);
            setFillingForm(channelForms.forms.find((f) => f.id === id) ?? null);
          }}
          onFillFormFromText={(id, text) => {
            setEditingEntry(null);
            setPastedReport(text);
            setFillingForm(channelForms.forms.find((f) => f.id === id) ?? null);
          }}
        />
        {/* Ready in advance in channels that have forms, so the first click opens it at once. */}
        <WhenOpened open={fillingForm !== null || channelForms.forms.length > 0}>
          <AppFormDialog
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
        </WhenOpened>
        <WhenOpened open={creating !== null}>
          <ApprovalDialog
            open={creating !== null}
            onClose={() => setCreating(null)}
            conversationId={meta.id}
            me={me}
            members={approverChoices}
            initialKind={creating ?? "general"}
            maxAttachmentMb={settings.max_attachment_mb}
            onCreated={() => void approvals.reload()}
          />
        </WhenOpened>
        {reporting ? <ReportDialog messageId={reporting.id} onClose={() => setReporting(null)} /> : null}
        {attendance.attendance?.rules ? (
          <WhenOpened open={noticeOpen}>
            <NoticeDialog
              open={noticeOpen}
              onClose={() => setNoticeOpen(false)}
              attendance={attendance.attendance}
              onSend={(body) => api.send({ body, mentions: [], replyToId: null, files: [] })}
              onChanged={attendance.reload}
            />
          </WhenOpened>
        ) : null}
        <WhenOpened open={registerOpen}>
          <AttendanceDialog
            open={registerOpen}
            onClose={() => {
              setRegisterOpen(false);
              void attendance.reload();
            }}
            conversationId={meta.id}
            channelName={meta.title}
          />
        </WhenOpened>
        <WhenOpened open={pollOpen}>
          <PollDialog open={pollOpen} onClose={() => setPollOpen(false)} conversationId={meta.id} me={me} onCreated={() => void polls.reload()} />
        </WhenOpened>
      </section>

      {panel?.type === "thread" ? (
        <ThreadPanel
          rootId={panel.rootId}
          api={api}
          people={people}
          me={me}
          permissions={permissions}
          mentionCandidates={mentionCandidates}
          maxAttachmentMb={settings.max_attachment_mb}
          disabledReason={disabledReason}
          onClose={() => setPanel(null)}
          onSaveEdit={onSaveEdit}
          onDelete={setPendingDelete}
          onReact={onReact}
          onCopy={onCopy}
        />
      ) : panel?.type === "details" ? (
        <DetailsPanel
          meta={meta}
          people={people}
          me={me}
          onOpen={(p) => setPanel({ type: p })}
          onTogglePref={(kind) => void togglePref(kind)}
          onToggleArchive={() => void setArchived(!meta.isArchived)}
          onClose={() => setPanel(null)}
        />
      ) : panel?.type === "members" ? (
        <MembersPanel
          meta={meta}
          people={people}
          me={me}
          onClose={() => setPanel(null)}
          onChanged={() => void reloadMeta()}
          onLeft={() => {
            refreshActivity();
            router.push("/chat");
          }}
        />
      ) : panel?.type === "files" ? (
        <FilesPanel conversationId={meta.id} clearedAt={meta.clearedAt} people={people} onJump={jumpTo} onClose={() => setPanel(null)} />
      ) : panel?.type === "pinned" ? (
        <PinnedPanel
          conversationId={meta.id}
          api={api}
          people={people}
          canPin={meta.canPost}
          onJump={jumpTo}
          onUnpin={(id) => {
            const m = api.store.messages.get(id);
            if (m) onPin(m, false);
            else
              void supabase.rpc("pin_message", { p_message_id: id, p_pinned: false }).then(({ error }) => {
                if (error) push({ tone: "error", title: "Couldn't unpin", description: friendlyError(error) });
              });
          }}
          onClose={() => setPanel(null)}
        />
      ) : panel?.type === "search" ? (
        <SearchPanel
          conversationId={meta.id}
          clearedAt={meta.clearedAt}
          people={people}
          isLoaded={(id) => api.store.timeline.includes(id)}
          onJump={(id) => {
            setHighlightedId(id);
            window.setTimeout(() => setHighlightedId(null), 2500);
          }}
          onClose={() => setPanel(null)}
        />
      ) : null}

      <WhenOpened open={forwarding !== null}>
        <ForwardDialog
          message={forwarding}
          attachments={forwarding ? (api.store.attachments.get(forwarding.id) ?? []) : []}
          onClose={() => setForwarding(null)}
        />
      </WhenOpened>

      {meta.kind === "direct" && meta.otherUserId ? (
        <WhenOpened open={addPeopleOpen}>
          <AddPeopleDialog open={addPeopleOpen} existingIds={[me, meta.otherUserId]} onClose={() => setAddPeopleOpen(false)} />
        </WhenOpened>
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        busy={deleting}
        title="Delete message?"
        description={
          pendingDelete && pendingDelete.sender_id === null
            ? "This removes the app post for everyone in the channel. The action is recorded in the audit log."
            : pendingDelete && pendingDelete.sender_id !== me
            ? "This removes the message for everyone. The action is recorded in the audit log."
            : "This removes the message and its files for everyone."
        }
        confirmLabel="Delete"
        onConfirm={() => void confirmDelete()}
        onClose={() => setPendingDelete(null)}
      />

      <ConfirmDialog
        open={clearOpen}
        busy={clearing}
        title="Clear chat history?"
        description="All messages up to now will be removed from this chat for you only. Other people keep their copy, and new messages will still appear here."
        confirmLabel="Clear history"
        onConfirm={() => void confirmClearHistory()}
        onClose={() => setClearOpen(false)}
      />

      <Dialog
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="Rename group"
        size="sm"
        footer={
          <>
            <Button onClick={() => setRenameOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void saveRename()}>
              Save
            </Button>
          </>
        }
      >
        <Field label="Group name" hint="Leave empty to show member names.">
          <Input value={renameValue} maxLength={80} onChange={(e) => setRenameValue(e.target.value)} />
        </Field>
      </Dialog>
    </div>
  );
}
