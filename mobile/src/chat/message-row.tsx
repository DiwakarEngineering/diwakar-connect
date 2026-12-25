import { memo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AlertCircle, Forward, Pencil, Pin } from "lucide-react-native";
import { dayLabel, messageTime } from "@/lib/format";
import type { Person } from "@/providers/people";
import { Avatar } from "@/components/ui";
import { colors } from "@/theme";
import { AttachmentList } from "./attachments";
import { STICKERS } from "./stickers";
import { PollCard, type PollView } from "./polls";
import { TableCardView, type MessageCard } from "./table-card";
import { ApprovalCard, type Approval } from "./approvals";
import type { FormEntryRef } from "./app-forms";
import type { Attachment, Message, Reaction } from "./use-conversation";

/** What a message can do. The same object for the life of the screen, so rows aren't redrawn because of it. */
export type RowActions = {
  openMenu: (m: Message) => void;
  react: (messageId: string, emoji: string) => void;
  retry: (messageId: string) => void;
  discard: (messageId: string) => void;
  editEntry: (messageId: string) => void;
  approvalsChanged: () => void;
  pollsChanged: () => void;
};

const NOBODY = new Map<string, Person>();

/** One message with its day heading. Redrawn only when something about this message changes. */
export const MessageRow = memo(function MessageRow({
  m,
  me,
  isAdmin,
  showDay,
  grouped,
  showSender,
  sender,
  parent,
  parentName,
  reactions,
  attachments,
  receipt,
  attendance,
  attendanceLate,
  card,
  entry,
  approval,
  poll,
  people = NOBODY,
  actions,
}: {
  m: Message;
  me: string;
  isAdmin: boolean;
  showDay: boolean;
  grouped: boolean;
  showSender: boolean;
  sender: Person | undefined;
  parent: Message | undefined;
  parentName: string | undefined;
  reactions: Reaction[];
  attachments: Attachment[];
  receipt: "sent" | "delivered" | "read" | null;
  /** What the message marked in the attendance channel, e.g. "Present · 9:42 AM". */
  attendance?: string;
  attendanceLate?: boolean;
  card: MessageCard | undefined;
  entry: FormEntryRef | undefined;
  approval: Approval | undefined;
  poll: PollView | undefined;
  /** Only given to polls and approvals, which show names. */
  people?: Map<string, Person>;
  actions: RowActions;
}) {
  const editButton =
    entry && !m.deleted_at ? (
      <Pressable accessibilityRole="button" accessibilityLabel="Edit entry" onPress={() => actions.editEntry(m.id)} style={st.editEntry} hitSlop={6}>
        <Pencil size={16} color={colors.brand700} />
        <Text style={st.editEntryText}>Edit entry{entry.editCount > 0 ? ` · corrected ${entry.editCount === 1 ? "once" : `${entry.editCount} times`}` : ""}</Text>
      </Pressable>
    ) : null;
  const inside = card ? (
    <>
      <TableCardView card={card.payload} source={card.source} intro={m.body} />
      {editButton}
    </>
  ) : editButton ? (
    editButton
  ) : approval ? (
    <ApprovalCard approval={approval} me={me} people={people} attachments={attachments} onChanged={actions.approvalsChanged} />
  ) : poll ? (
    <PollCard poll={poll} me={me} isAdmin={isAdmin} people={people} onChanged={actions.pollsChanged} />
  ) : undefined;
  return (
    <View>
      {showDay ? (
        <View style={st.day}>
          <Text style={st.dayText}>{dayLabel(m.created_at)}</Text>
        </View>
      ) : null}
      <Bubble
        m={m}
        me={me}
        grouped={grouped}
        showSender={showSender}
        sender={sender}
        parent={parent}
        parentName={parentName}
        reactions={reactions}
        attachments={attachments}
        receipt={receipt}
        attendance={attendance}
        attendanceLate={attendanceLate}
        appName={m.sender_id ? undefined : card?.source}
        poll={inside}
        onLongPress={() => {
          if (!m.deleted_at && !m.pending && m.kind === "user") actions.openMenu(m);
        }}
        onReact={(emoji) => actions.react(m.id, emoji)}
        onRetry={() => actions.retry(m.id)}
        onDiscard={() => actions.discard(m.id)}
      />
    </View>
  );
});

export function StickerView({ id, small }: { id: string; small?: boolean }) {
  const s = STICKERS.find((x) => x.id === id);
  if (!s) return <Text style={{ fontStyle: "italic", color: colors.ink400 }}>Sticker</Text>;
  const Icon = s.icon;
  const size = small ? 72 : 112;
  return (
    <View accessibilityLabel={`Sticker: ${s.label}`} style={{ width: size, height: size, borderRadius: 18, backgroundColor: s.bg, alignItems: "center", justifyContent: "center", gap: 4, padding: 6 }}>
      <Icon size={small ? 26 : 40} color={s.fg} strokeWidth={2.2} />
      <Text style={{ color: s.fg, fontWeight: "700", fontSize: small ? 10 : 12, textAlign: "center" }}>{s.label}</Text>
    </View>
  );
}

function Bubble({
  m,
  me,
  grouped,
  showSender,
  sender,
  parent,
  parentName,
  reactions,
  attachments,
  receipt,
  attendance,
  attendanceLate,
  poll,
  appName,
  onLongPress,
  onReact,
  onRetry,
  onDiscard,
}: {
  m: Message;
  me: string;
  grouped: boolean;
  showSender: boolean;
  sender: Person | undefined;
  parent: Message | undefined;
  parentName: string | undefined;
  reactions: { user_id: string; emoji: string }[];
  attachments: Attachment[];
  receipt: "sent" | "delivered" | "read" | null;
  attendance?: string;
  attendanceLate?: boolean;
  poll?: ReactNode;
  appName?: string;
  onLongPress: () => void;
  onReact: (emoji: string) => void;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  if (m.kind === "system") {
    return (
      <View style={st.system}>
        <Text style={st.systemText}>
          {m.sender_id ? <Text style={{ fontWeight: "600" }}>{sender?.display_name ?? "Someone"} </Text> : null}
          {m.body} · {messageTime(m.created_at)}
        </Text>
      </View>
    );
  }
  const own = m.sender_id === me;
  const name = sender?.display_name ?? (m.sender_id ? "Former employee" : (appName ?? "Diwakar Connect"));
  const grouped_r = new Map<string, number>();
  const mine = new Set<string>();
  for (const r of reactions) {
    grouped_r.set(r.emoji, (grouped_r.get(r.emoji) ?? 0) + 1);
    if (r.user_id === me) mine.add(r.emoji);
  }
  const deleted = !!m.deleted_at;
  const pollCard = !deleted && poll ? poll : null;
  const stickerOnly = (!!m.sticker && !m.body && attachments.length === 0) || !!pollCard;
  return (
    <View style={[st.msgRow, own ? { justifyContent: "flex-end" } : null, { marginTop: grouped ? 2 : 10 }]}>
      {!own ? <View style={{ width: 32 }}>{!grouped ? <Avatar name={name} path={sender?.avatar_path} userId={m.sender_id ?? undefined} profileCard size="sm" /> : null}</View> : null}
      <View style={{ maxWidth: pollCard ? "88%" : "78%", alignItems: own ? "flex-end" : "flex-start" }}>
        {!own && showSender && !grouped ? <Text style={st.sender}>{name}</Text> : null}
        <Pressable
          onLongPress={onLongPress}
          delayLongPress={300}
          accessibilityHint="Long-press for message options"
          style={[
            stickerOnly ? null : st.bubble,
            stickerOnly ? null : own ? st.bubbleOwn : st.bubbleOther,
            m.pending && { opacity: 0.65 },
          ]}
        >
          {m.pinned_at && !deleted ? (
            <View style={st.pinned}>
              <Pin size={11} color={own ? colors.brand100 : colors.brand700} />
              <Text style={[st.pinnedText, own && { color: colors.brand100 }]}>Pinned</Text>
            </View>
          ) : null}
          {m.forwarded_from_id && !deleted ? (
            <View style={st.pinned}>
              <Forward size={11} color={own ? colors.brand100 : colors.ink500} />
              <Text style={[st.pinnedText, { color: own ? colors.brand100 : colors.ink500, fontStyle: "italic" }]}>Forwarded</Text>
            </View>
          ) : null}
          {m.reply_to_id && !deleted ? (
            <View style={[st.quote, own && { backgroundColor: "rgba(255,255,255,0.18)", borderLeftColor: colors.white }]}>
              <Text style={[st.quoteName, own && { color: colors.white }]}>{parentName ?? "Reply"}</Text>
              <Text style={[st.quoteText, own && { color: colors.brand100 }]} numberOfLines={2}>
                {parent ? (parent.deleted_at ? "Message deleted" : parent.body || "Attachment") : "Original message"}
              </Text>
            </View>
          ) : null}
          {deleted ? (
            <Text style={[st.body, { fontStyle: "italic", color: own ? colors.brand100 : colors.ink400 }]}>
              {m.deleted_by && m.deleted_by !== m.sender_id ? "Removed by an administrator" : "This message was deleted"}
            </Text>
          ) : pollCard ? (
            pollCard
          ) : (
            <>
              {m.sticker ? <StickerView id={m.sticker} /> : null}
              {m.body ? <Text style={[st.body, own && { color: colors.white }]} selectable>{m.body}</Text> : null}
              <AttachmentList items={attachments} own={own} />
            </>
          )}
        </Pressable>
        {m.failed ? (
          <View style={st.failed}>
            <AlertCircle size={14} color={colors.danger600} />
            <Text style={st.failedText}>Not sent.</Text>
            <Pressable onPress={onRetry} hitSlop={8}><Text style={[st.failedText, { fontWeight: "700", textDecorationLine: "underline" }]}>Retry</Text></Pressable>
            <Pressable onPress={onDiscard} hitSlop={8}><Text style={[st.failedText, { color: colors.ink500, textDecorationLine: "underline" }]}>Discard</Text></Pressable>
          </View>
        ) : (
          <Text style={st.meta}>
            {m.pending ? "Sending..." : messageTime(m.created_at)}
            {m.edited_at && !deleted ? " · edited" : ""}
            {receipt ? <Text style={{ color: receipt === "read" ? colors.brand600 : colors.ink400 }}>{receipt === "sent" ? "  ✓" : "  ✓✓"}</Text> : null}
          </Text>
        )}
        {attendance ? <Text style={[st.attendance, attendanceLate && { color: colors.warning600 }]}>✓ {attendance}</Text> : null}
        {grouped_r.size ? (
          <View style={[st.reactions, own && { justifyContent: "flex-end" }]}>
            {Array.from(grouped_r.entries()).map(([emoji, count]) => (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={`${emoji} ${count}`}
                accessibilityState={{ selected: mine.has(emoji) }}
                onPress={() => onReact(emoji)}
                style={[st.reaction, mine.has(emoji) && st.reactionMine]}
              >
                <Text style={{ fontSize: 13 }}>{emoji}</Text>
                <Text style={st.reactionCount}>{count}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}


const st = StyleSheet.create({
  editEntry: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", marginTop: 6, paddingVertical: 6, paddingHorizontal: 10, borderRadius: 14, backgroundColor: colors.brand50 },
  editEntryText: { fontSize: 13, fontWeight: "600", color: colors.brand700 },
  day: { alignItems: "center", marginVertical: 10 },
  dayText: { fontSize: 12, fontWeight: "600", color: colors.ink600, backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, paddingVertical: 3, borderRadius: 12, overflow: "hidden" },
  system: { alignItems: "center", marginVertical: 6, paddingHorizontal: 24 },
  systemText: { fontSize: 12, color: colors.ink600, backgroundColor: colors.ink100, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12, overflow: "hidden", textAlign: "center" },
  msgRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 12 },
  sender: { fontSize: 12, fontWeight: "600", color: colors.ink600, marginBottom: 3, marginLeft: 4 },
  bubble: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18 },
  bubbleOwn: { backgroundColor: colors.brand600, borderBottomRightRadius: 6 },
  bubbleOther: { backgroundColor: colors.ink100, borderBottomLeftRadius: 6 },
  body: { fontSize: 16, lineHeight: 22, color: colors.ink900 },
  attendance: { fontSize: 12, fontWeight: "700", color: colors.success600, marginTop: 2, marginHorizontal: 4 },
  meta: { fontSize: 11, color: colors.ink400, marginTop: 3, marginHorizontal: 4 },
  quote: { borderLeftWidth: 3, borderLeftColor: colors.brand400, backgroundColor: colors.white, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, marginBottom: 6 },
  quoteName: { fontSize: 12, fontWeight: "700", color: colors.ink700 },
  quoteText: { fontSize: 13, color: colors.ink600 },
  pinned: { flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 2 },
  pinnedText: { fontSize: 11, fontWeight: "700", color: colors.brand700 },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 4 },
  reaction: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, height: 26, borderRadius: 13, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  reactionMine: { borderColor: colors.brand300, backgroundColor: colors.brand50 },
  reactionCount: { fontSize: 12, fontWeight: "600", color: colors.ink700 },
  failed: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  failedText: { fontSize: 12, color: colors.danger600 },
});
