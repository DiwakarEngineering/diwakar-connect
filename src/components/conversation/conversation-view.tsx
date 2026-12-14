"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MessageSquareOff, PencilLine } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { usePeopleById } from "@/components/providers/people-provider";
import { useActivity } from "@/components/providers/activity-provider";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { callsAvailable, useActiveCall, useCallConfig } from "@/components/calls/use-call-config";
import { useConversationMeta } from "./use-conversation-meta";
import { useMessages } from "./use-messages";
import { useTyping } from "./use-typing";
import { ConversationHeader } from "./conversation-header";
import { MessageList, type MessagePermissions } from "./message-list";
import { Composer } from "./composer";
import { ThreadPanel } from "./thread-panel";
import { MembersPanel } from "./members-panel";
import { SearchPanel } from "./search-panel";
import { FilesPanel } from "./files-panel";
import { PinnedPanel } from "./pinned-panel";
import { ForwardDialog } from "./forward-dialog";
import { AddPeopleDialog } from "./add-people-dialog";
import type { Attachment, ConversationMeta, Message } from "./types";
import { useConversationApprovals, type ApprovalKind } from "@/components/approvals/approvals";
import { ApprovalCard } from "@/components/approvals/approval-card";
import { ApprovalDialog } from "@/components/approvals/approval-dialog";
import { useConversationPolls } from "@/components/polls/polls";
import { PollCard } from "@/components/polls/poll-card";
import { PollDialog } from "@/components/polls/poll-dialog";
import { useMessageCards } from "@/components/cards/message-cards";
import { TableCardView } from "@/components/cards/table-card";
import { getFormEntry, useChannelForms, useFormEntries, type ChannelForm } from "@/components/forms/use-channel-forms";
import { AppFormDialog } from "@/components/forms/app-form-dialog";
import type { FormValues } from "@/lib/app-forms";
import { FormsBar } from "@/components/forms/forms-bar";

type Panel =
  | { type: "thread"; rootId: string }
  | { type: "members" }
  | { type: "search" }
  | { type: "files" }
  | { type: "pinned" }
  | null;
type Receipt = { read: string | null; delivered: string | null };

/** A full conversation (direct, group or channel): header, history, composer and side panels. */
export function ConversationView({ conversationId, backHref }: { conversationId: string; backHref: string }) {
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
  const { refresh: refreshActivity } = useActivity();
  const { push } = useToast();
  const me = session.userId;
  const api = useMessages(meta.id, meta.clearedAt);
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
  const [receipts, setReceipts] = useState<Map<string, Receipt>>(new Map());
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
      markTimer.current = window.setTimeout(async () => {
        await supabase.rpc("mark_conversation_read", { p_conversation_id: meta.id });
        refreshActivity();
      }, 600);
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [lastId, meta.id, refreshActivity, supabase]);

  // "Seen" markers for direct and group chats.
  const loadReceipts = useCallback(async () => {
    if (meta.kind === "channel") return;
    const { data } = await supabase.rpc("get_message_receipts", { p_conversation_id: meta.id });
    setReceipts(new Map((data ?? []).map((r) => [r.user_id, { read: r.last_read_at, delivered: r.last_delivered_at }])));
  }, [meta.id, meta.kind, supabase]);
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
  const [canManageApps, setCanManageApps] = useState(false);
  useEffect(() => {
    if (meta.kind !== "channel") return;
    let live = true;
    void supabase
      .rpc("can_manage_webhooks", { p_conversation_id: meta.id })
      .then(({ data }) => live && setCanManageApps(!!data));
    return () => {
      live = false;
    };
  }, [meta.id, meta.kind, supabase]);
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

  // --- Actions --------------------------------------------------------------
  const onSaveEdit = useCallback(
    async (m: Message, body: string) => {
      const mentions = m.mentions.filter((id) => {
        const name = people.get(id)?.display_name;
        return !!name && body.includes(`@${name}`);
      });
      try {
        await api.edit(m.id, body, mentions);
        return true;
      } catch (e) {
        push({ tone: "error", title: "Couldn't edit message", description: e instanceof Error ? e.message : undefined });
        return false;
      }
    },
    [api, people, push],
  );

  const onReact = useCallback(
    (m: Message, emoji: string) => {
      api.toggleReaction(m.id, emoji).catch((e: unknown) =>
        push({ tone: "error", title: "Reaction not saved", description: e instanceof Error ? e.message : undefined }),
      );
    },
    [api, push],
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

  const onPin = useCallback(
    (m: Message, pinned: boolean) => {
      api
        .setPinned(m.id, pinned)
        .then(() => push({ tone: "success", title: pinned ? "Message pinned for everyone" : "Message unpinned" }))
        .catch((e: unknown) => push({ tone: "error", title: "Pin not saved", description: e instanceof Error ? e.message : undefined }));
    },
    [api, push],
  );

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
        <MessageList
          api={api}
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
          onOpenThread={(m) => setPanel({ type: "thread", rootId: m.id })}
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
        <PollDialog open={pollOpen} onClose={() => setPollOpen(false)} conversationId={meta.id} me={me} onCreated={() => void polls.reload()} />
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

      <ForwardDialog
        message={forwarding}
        attachments={forwarding ? (api.store.attachments.get(forwarding.id) ?? []) : []}
        onClose={() => setForwarding(null)}
      />

      {meta.kind === "direct" && meta.otherUserId ? (
        <AddPeopleDialog open={addPeopleOpen} existingIds={[me, meta.otherUserId]} onClose={() => setAddPeopleOpen(false)} />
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
