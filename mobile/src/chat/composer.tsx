import { memo, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { Alert, Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { Camera, ClipboardList, Image as ImageIcon, Paperclip, Plus, SendHorizontal, Sticker as StickerIcon, X } from "lucide-react-native";
import { looksLikeReport } from "@/lib/report-paste";
import type { Person } from "@/providers/people";
import { ActionSheet } from "@/components/action-sheet";
import { IconButton } from "@/components/ui";
import { colors } from "@/theme";
import type { ChannelForm } from "./app-forms";
import { supportsUpgrade } from "./conversation-cache";
import { StickerView } from "./message-row";
import { STICKERS } from "./stickers";
import type { LocalFile, Message, SendInput } from "./use-conversation";
import { VoiceButton } from "./voice-button";

export type ComposerHandle = { reply: (m: Message) => void; edit: (m: Message) => void };

/**
 * The message box: text, files, stickers and voice notes, replying and editing.
 * What is being typed stays in here, so a key press doesn't redraw the conversation.
 */
export const Composer = memo(function Composer({
  ref,
  me,
  placeholder,
  memberIds,
  people,
  maxMb,
  forms,
  hasExtras,
  keyboardOpen,
  bottomInset,
  onPlus,
  onFillReport,
  send,
  edit,
  notifyTyping,
  notifyStopped,
}: {
  ref: Ref<ComposerHandle>;
  me: string;
  placeholder: string;
  memberIds: string[];
  people: Map<string, Person>;
  maxMb: number;
  forms: ChannelForm[];
  /** Approvals, bills, polls or forms can be sent from here (the "+" button). */
  hasExtras: boolean;
  keyboardOpen: boolean;
  bottomInset: number;
  onPlus: () => void;
  /** A daily report was pasted: fill this form from it. */
  onFillReport: (form: ChannelForm, text: string) => void;
  send: (input: SendInput) => Promise<string>;
  edit: (messageId: string, body: string) => Promise<void>;
  notifyTyping: () => void;
  notifyStopped: () => void;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [stickersOpen, setStickersOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [reportDismissed, setReportDismissed] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);
  useImperativeHandle(
    ref,
    () => ({
      reply: (m) => {
        setReplyTo(m);
        inputRef.current?.focus();
      },
      edit: (m) => {
        setEditing(m);
        setText(m.body);
        inputRef.current?.focus();
      },
    }),
    [],
  );

  function addFiles(list: LocalFile[]) {
    const ok = list.filter((f) => {
      if (f.size > maxMb * 1024 * 1024) {
        Alert.alert("File too large", `"${f.name}" is larger than ${maxMb} MB.`);
        return false;
      }
      return true;
    });
    setFiles((cur) => [...cur, ...ok].slice(0, 10));
  }

  async function pickImages(camera: boolean) {
    const perm = camera ? await ImagePicker.requestCameraPermissionsAsync() : { granted: true };
    if (!perm.granted) {
      Alert.alert("Camera access needed", "Allow camera access for Diwakar Connect in your phone's settings.");
      return;
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images", "videos"], quality: 0.8, allowsMultipleSelection: !camera, selectionLimit: 10 };
    const res = camera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled) return;
    addFiles(
      res.assets.map((a, i) => ({
        uri: a.uri,
        name: a.fileName ?? `${a.type === "video" ? "Video" : "Photo"} ${new Date().toISOString().slice(0, 10)} ${i + 1}.${a.type === "video" ? "mp4" : "jpg"}`,
        mimeType: a.mimeType ?? (a.type === "video" ? "video/mp4" : "image/jpeg"),
        size: a.fileSize ?? 1,
      })),
    );
  }

  async function pickDocuments() {
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (res.canceled) return;
    addFiles(res.assets.map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType ?? "application/octet-stream", size: a.size ?? 1 })));
  }

  async function submit() {
    const body = text.trim();
    if (editing) {
      if (!body) return;
      const target = editing;
      setEditing(null);
      setText("");
      try {
        await edit(target.id, body);
      } catch (e) {
        Alert.alert("Couldn't edit", e instanceof Error ? e.message : undefined);
      }
      return;
    }
    if (!body && files.length === 0) return;
    // Keep @mentions for members whose full name still appears in the text.
    const mentions = memberIds.filter((m) => m !== me && people.get(m) && body.includes(`@${people.get(m)!.display_name}`));
    const input = { body, mentions, replyToId: replyTo?.id ?? null, files };
    setText("");
    setFiles([]);
    setReplyTo(null);
    notifyStopped();
    try {
      await send(input);
    } catch (e) {
      Alert.alert("Message not sent", e instanceof Error ? e.message : undefined);
    }
  }

  async function sendQuick(extra: { sticker?: string; files?: LocalFile[] }) {
    try {
      await send({ body: "", mentions: [], replyToId: replyTo?.id ?? null, files: extra.files ?? [], sticker: extra.sticker ?? null });
      setReplyTo(null);
    } catch (e) {
      Alert.alert("Message not sent", e instanceof Error ? e.message : undefined);
    }
  }

  const canSend = (text.trim().length > 0 || files.length > 0) && !recording;
  // A daily report pasted in the message box (the WhatsApp text): offer to fill the channel's form from it.
  const reportForm = useMemo(() => {
    if (reportDismissed || !forms.length || !looksLikeReport(text)) return null;
    return forms.find((f) => /generation/i.test(f.name)) ?? forms[0]!;
  }, [reportDismissed, forms, text]);

  return (
    <>
    <View style={[st.composer, { paddingBottom: keyboardOpen ? 8 : Math.max(bottomInset, 8) }]}>
      {replyTo || editing ? (
        <View style={st.replyBar}>
          <View style={{ flex: 1 }}>
            <Text style={st.replyTitle}>{editing ? "Editing message" : `Replying to ${(replyTo?.sender_id && people.get(replyTo.sender_id)?.display_name) || "message"}`}</Text>
            <Text style={st.replyText} numberOfLines={1}>{(editing ?? replyTo)?.body || "Attachment"}</Text>
          </View>
          <IconButton label="Cancel" onPress={() => { setReplyTo(null); if (editing) { setEditing(null); setText(""); } }}>
            <X size={18} color={colors.ink500} />
          </IconButton>
        </View>
      ) : null}
      {files.length ? (
        <View style={st.files}>
          {files.map((f, i) => (
            <View key={`${f.uri}-${i}`} style={st.fileChip}>
              <Text style={st.fileChipText} numberOfLines={1}>{f.name}</Text>
              <Pressable accessibilityLabel={`Remove ${f.name}`} onPress={() => setFiles((all) => all.filter((_, j) => j !== i))} hitSlop={8}>
                <X size={14} color={colors.ink500} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {reportForm && !recording && !editing ? (
        <View style={st.reportBar} accessibilityLiveRegion="polite">
          <ClipboardList size={16} color={colors.brand700} />
          <Text style={st.reportBarText}>This looks like a daily generation report.</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              onFillReport(reportForm, text);
              setText("");
              setReportDismissed(false);
            }}
            style={st.reportBarFill}
          >
            <Text style={st.reportBarFillText}>Fill {reportForm.name}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Send as a message" onPress={() => setReportDismissed(true)} hitSlop={8}>
            <X size={16} color={colors.ink500} />
          </Pressable>
        </View>
      ) : null}
      <View style={st.inputRow}>
        {recording ? null : (
          <>
            {hasExtras ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Approvals, bills, polls and forms" onPress={onPlus} style={st.plus}>
                <Plus size={20} color={colors.brand600} />
              </Pressable>
            ) : null}
            <IconButton label="Add attachment" onPress={() => setAttachOpen(true)}>
              <Paperclip size={22} color={colors.ink500} />
            </IconButton>
            <View style={st.inputWrap}>
              <TextInput
                ref={inputRef}
                value={text}
                onChangeText={(v) => {
                  setText(v);
                  if (!v.trim()) setReportDismissed(false);
                  if (v.trim()) notifyTyping();
                }}
                placeholder={placeholder}
                placeholderTextColor={colors.ink400}
                multiline
                maxLength={8000}
                style={st.input}
                accessibilityLabel="Message"
              />
              <Pressable accessibilityRole="button" accessibilityLabel="Stickers" onPress={() => setStickersOpen(true)} hitSlop={6} style={{ padding: 6 }}>
                <StickerIcon size={20} color={colors.ink400} />
              </Pressable>
            </View>
          </>
        )}
        {canSend || editing ? (
          <Pressable accessibilityRole="button" accessibilityLabel={editing ? "Save edit" : "Send message"} onPress={() => void submit()} style={st.send}>
            <SendHorizontal size={20} color={colors.white} />
          </Pressable>
        ) : (
          <VoiceButton onActive={setRecording} onRecorded={(f) => void sendQuick({ files: [f] })} />
        )}
      </View>
    </View>
      <ActionSheet
        visible={attachOpen}
        title="Attach"
        onClose={() => setAttachOpen(false)}
        actions={[
          { label: "Photo or video", icon: <ImageIcon size={20} color={colors.ink600} />, onPress: () => void pickImages(false) },
          { label: "Take a photo", icon: <Camera size={20} color={colors.ink600} />, onPress: () => void pickImages(true) },
          { label: "Document", icon: <Paperclip size={20} color={colors.ink600} />, onPress: () => void pickDocuments() },
        ]}
      />
      <ActionSheet
        visible={stickersOpen}
        title="Stickers"
        onClose={() => setStickersOpen(false)}
        actions={[]}
        header={
          <View style={st.stickerGrid}>
            {STICKERS.map((s) => (
              <Pressable
                key={s.id}
                accessibilityRole="button"
                accessibilityLabel={`Send ${s.label} sticker`}
                onPress={() => {
                  setStickersOpen(false);
                  if (!supportsUpgrade()) {
                    Alert.alert("Stickers aren't available yet", "Stickers need the latest server update.");
                    return;
                  }
                  void sendQuick({ sticker: s.id });
                }}
              >
                <StickerView id={s.id} small />
              </Pressable>
            ))}
          </View>
        }
      />
    </>
  );
});

const st = StyleSheet.create({
  reportBar: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", backgroundColor: colors.brand50, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 6 },
  reportBarText: { flex: 1, minWidth: 140, fontSize: 13, color: colors.brand800 },
  reportBarFill: { backgroundColor: colors.brand600, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
  reportBarFillText: { fontSize: 13, fontWeight: "700", color: colors.white },
  composer: { borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.white, paddingTop: 8, paddingHorizontal: 8, gap: 6 },
  replyBar: { flexDirection: "row", alignItems: "center", backgroundColor: colors.brand50, borderLeftWidth: 3, borderLeftColor: colors.brand500, borderRadius: 10, paddingLeft: 10 },
  replyTitle: { fontSize: 12, fontWeight: "700", color: colors.brand800 },
  replyText: { fontSize: 13, color: colors.ink600 },
  files: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 4 },
  fileChip: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 200, backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  fileChipText: { fontSize: 13, color: colors.ink800, flexShrink: 1 },
  inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 4 },
  inputWrap: { flex: 1, flexDirection: "row", alignItems: "flex-end", minHeight: 42, borderRadius: 21, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.canvas, paddingLeft: 14, paddingRight: 4 },
  input: { flex: 1, maxHeight: 120, fontSize: 16, color: colors.ink900, paddingTop: Platform.OS === "ios" ? 11 : 8, paddingBottom: Platform.OS === "ios" ? 11 : 8 },
  send: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.brand600, alignItems: "center", justifyContent: "center" },
  plus: { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.brand50, alignItems: "center", justifyContent: "center", marginBottom: 3 },
  stickerGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10, justifyContent: "center", paddingVertical: 8 },
});
