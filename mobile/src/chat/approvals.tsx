import { useCallback, useEffect, useMemo, useState, type ComponentProps } from "react";
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Check, CircleCheck, CircleX, FileText, IndianRupee, Paperclip, RotateCcw, Undo2, X } from "lucide-react-native";
import type { Tables } from "@/lib/database.types";
import { fullDateTime } from "@/lib/format";
import { reuseRows, useCachedState } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import type { Person } from "@/providers/people";
import { Avatar, Button, IconButton } from "@/components/ui";
import { colors } from "@/theme";
import { AttachmentList } from "./attachments";
import type { LocalFile, SendInput } from "./use-conversation";

export type ApprovalRequest = Tables<"approval_requests">;
export type ApprovalApprover = Tables<"approval_approvers">;
export type ApprovalKind = ApprovalRequest["kind"];
export type ApprovalStatus = ApprovalRequest["status"];
export type Approval = ApprovalRequest & { approvers: ApprovalApprover[] };
type Attachments = ComponentProps<typeof AttachmentList>["items"];

export const KIND_LABEL: Record<ApprovalKind, string> = { general: "Approval", bill: "Bill", document: "Document" };
const CATEGORIES = ["Material", "Diesel / fuel", "Travel", "Labour", "Services", "Equipment", "Other"];

/** Same colours as the website's approval cards. */
export const STATUS_META: Record<ApprovalStatus, { label: string; fg: string; bg: string; head: string; icon: string }> = {
  pending: { label: "Waiting", fg: "#8A5A00", bg: "#FFF1D6", head: colors.brand50, icon: colors.brand600 },
  approved: { label: "Approved", fg: colors.success600, bg: colors.success50, head: colors.success50, icon: colors.success600 },
  rejected: { label: "Rejected", fg: colors.danger600, bg: colors.danger50, head: colors.danger50, icon: colors.danger600 },
  changes_requested: { label: "Changes asked", fg: "#2B4C9B", bg: "#E7EEFF", head: "#F1F5FF", icon: "#2B4C9B" },
  cancelled: { label: "Withdrawn", fg: colors.ink600, bg: colors.ink100, head: colors.canvas, icon: colors.ink500 },
  shared: { label: "Shared", fg: colors.ink700, bg: colors.ink100, head: colors.canvas, icon: colors.ink600 },
};

const DECISION_LABEL = { pending: "Waiting", approved: "Approved", rejected: "Rejected", changes_requested: "Asked for changes" } as const;

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
export const money = (n: number | null | undefined) => (n === null || n === undefined ? "" : inr.format(Number(n)));
export const total = (r: Pick<ApprovalRequest, "amount" | "tax_amount">) =>
  r.amount === null && r.tax_amount === null ? null : Number(r.amount ?? 0) + Number(r.tax_amount ?? 0);

const missingFn = (e: { message?: string; code?: string } | null | undefined) =>
  /function .* does not exist|could not find the function|PGRST202/i.test(`${e?.message ?? ""} ${e?.code ?? ""}`);

/** Text stored as the chat message (shown in previews and by older apps). Same wording as the website. */
function summaryText(kind: ApprovalKind, title: string, amount: number | null, needsApproval: boolean) {
  const what = kind === "bill" ? (needsApproval ? "Bill for approval" : "Bill") : kind === "document" ? (needsApproval ? "Document for sign-off" : "Document") : "Approval request";
  return `${what}: ${title}${amount !== null ? ` · ${inr.format(amount)}` : ""}`;
}

const NO_APPROVALS: Approval[] = [];

/** The approval requests of one conversation, live (cards in the chat). */
export function useConversationApprovals(conversationId: string) {
  const [items, setItems] = useCachedState<Approval[]>(`conv-approvals:${conversationId}`, NO_APPROVALS);
  const [available, setAvailable] = useState(true);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("approval_requests").select("*").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(500);
    if (error) {
      if (/approval_requests|does not exist|schema cache/i.test(error.message)) setAvailable(false);
      return;
    }
    const ids = (data ?? []).map((r) => r.id);
    const { data: approvers } = ids.length ? await supabase.from("approval_approvers").select("*").in("request_id", ids) : { data: [] as ApprovalApprover[] };
    const byReq = new Map<string, ApprovalApprover[]>();
    for (const a of approvers ?? []) byReq.set(a.request_id, [...(byReq.get(a.request_id) ?? []), a]);
    const requests = (data ?? []).map((r) => ({ ...r, approvers: byReq.get(r.id) ?? [] }));
    setItems((prev) => reuseRows(prev, requests, (r) => r.id));
    setAvailable(true);
  }, [conversationId, setItems]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const channel = supabase
      .channel(`approvals:${conversationId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_requests", filter: `conversation_id=eq.${conversationId}` }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_approvers" }, () => void load())
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [conversationId, load]);

  const byMessage = useMemo(() => new Map(items.filter((i) => i.message_id).map((i) => [i.message_id!, i])), [items]);
  return { byMessage, available, reload: load };
}

/** An approval request / shared bill or document, as a card in the chat: approve, reject or ask for changes. */
export function ApprovalCard({
  approval: a,
  me,
  people,
  attachments,
  onChanged,
}: {
  approval: Approval;
  me: string;
  people: Map<string, Person>;
  attachments: Attachments;
  onChanged: () => void;
}) {
  const [noteFor, setNoteFor] = useState<"rejected" | "changes_requested" | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const mine = a.approvers.find((x) => x.user_id === me);
  const canDecide = a.status === "pending" && mine?.decision === "pending";
  const canWithdraw = a.status === "pending" && a.requester_id === me;
  const meta = STATUS_META[a.status];
  const nameOf = (id: string | null) => (id === me ? "You" : (id && people.get(id)?.display_name) || "Someone");
  const Icon = a.kind === "bill" ? IndianRupee : a.kind === "document" ? FileText : a.status === "rejected" ? CircleX : CircleCheck;
  const sum = total(a);

  async function decide(decision: "approved" | "rejected" | "changes_requested", text?: string) {
    setBusy(true);
    const { error } = await supabase.rpc("decide_approval", { p_request_id: a.id, p_decision: decision, p_note: text?.trim() || null });
    setBusy(false);
    if (error) return Alert.alert("Couldn't save your decision", friendlyError(error));
    setNoteFor(null);
    setNote("");
    onChanged();
  }

  function withdraw() {
    Alert.alert("Withdraw this request?", "The approvers won't be able to act on it.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Withdraw",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          const { error } = await supabase.rpc("cancel_approval", { p_request_id: a.id });
          setBusy(false);
          if (error) Alert.alert("Couldn't withdraw", friendlyError(error));
          else onChanged();
        },
      },
    ]);
  }

  const rows: [string, string][] = [];
  if (a.amount !== null || a.tax_amount !== null) rows.push(["Amount", `${money(a.amount ?? 0)}${a.tax_amount ? ` + GST ${money(a.tax_amount)} = ${money(sum)}` : ""}`]);
  if (a.vendor) rows.push(["Vendor", a.vendor]);
  if (a.bill_number || a.bill_date)
    rows.push(["Bill", [a.bill_number, a.bill_date ? new Date(a.bill_date + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : null].filter(Boolean).join(" · ")]);
  if (a.category) rows.push(["Category", a.category]);
  if (a.project) rows.push(["Project / site", a.project]);
  if (a.due_at && a.status === "pending") rows.push(["Needed by", fullDateTime(a.due_at)]);

  return (
    <View style={st.card}>
      <View style={[st.head, { backgroundColor: meta.head }]}>
        <View style={[st.headIcon, { backgroundColor: meta.icon }]}>
          <Icon size={16} color={colors.white} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={st.kicker}>
            {KIND_LABEL[a.kind].toUpperCase()}
            {a.needs_approval ? (a.kind === "general" ? " REQUEST" : " FOR APPROVAL") : " SHARED"}
          </Text>
          <Text style={st.title} numberOfLines={2}>{a.title}</Text>
        </View>
        <View style={[st.chip, { backgroundColor: canDecide ? colors.brand600 : meta.bg }]}>
          <Text style={[st.chipText, { color: canDecide ? colors.white : meta.fg }]}>{canDecide ? "Your turn" : meta.label}</Text>
        </View>
      </View>

      {rows.length ? (
        <View style={st.rows}>
          {rows.map(([k, v]) => (
            <View key={k} style={st.row}>
              <Text style={st.rowKey}>{k}</Text>
              <Text style={st.rowVal}>{v}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {a.details ? <Text style={st.details}>{a.details}</Text> : null}
      {attachments.length ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <AttachmentList items={attachments} own={false} />
        </View>
      ) : null}

      <View style={st.foot}>
        {a.needs_approval ? (
          <>
            {a.approvers.map((x) => (
              <Text key={x.user_id} style={st.footText}>
                <Text style={{ fontWeight: "700", color: x.decision === "approved" ? colors.success600 : x.decision === "rejected" ? colors.danger600 : x.decision === "changes_requested" ? "#2B4C9B" : colors.ink700 }}>
                  {nameOf(x.user_id)}: {DECISION_LABEL[x.decision]}
                </Text>
                {x.decided_at ? ` · ${fullDateTime(x.decided_at)}` : ""}
                {x.note ? `\n“${x.note}”` : ""}
              </Text>
            ))}
            <Text style={[st.footText, { color: colors.ink400 }]}>
              Requested by {nameOf(a.requester_id)} · {fullDateTime(a.created_at)}
              {a.status === "cancelled" ? " · withdrawn" : ""}
            </Text>
          </>
        ) : (
          <Text style={[st.footText, { color: colors.ink400 }]}>Shared by {nameOf(a.requester_id)} · {fullDateTime(a.created_at)}</Text>
        )}
      </View>

      {canDecide ? (
        noteFor ? (
          <View style={st.noteBox}>
            <TextInput
              value={note}
              onChangeText={setNote}
              multiline
              maxLength={500}
              autoFocus
              placeholder={noteFor === "rejected" ? "Reason (shown to everyone in the chat)" : "What should be changed?"}
              placeholderTextColor={colors.ink400}
              style={st.noteInput}
              accessibilityLabel="Note"
            />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button title="Back" variant="secondary" onPress={() => setNoteFor(null)} disabled={busy} style={{ flex: 1 }} />
              <Button title={noteFor === "rejected" ? "Reject" : "Ask for changes"} variant={noteFor === "rejected" ? "danger" : "primary"} loading={busy} onPress={() => void decide(noteFor, note)} style={{ flex: 1.4 }} />
            </View>
          </View>
        ) : (
          <View style={st.actions}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void decide("approved")} style={[st.action, { backgroundColor: colors.success600, borderColor: colors.success600 }]}>
              <Check size={16} color={colors.white} />
              <Text style={[st.actionText, { color: colors.white }]}>Approve</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setNoteFor("rejected")} style={st.action}>
              <X size={16} color={colors.danger600} />
              <Text style={[st.actionText, { color: colors.danger600 }]}>Reject</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setNoteFor("changes_requested")} style={st.action}>
              <RotateCcw size={15} color={colors.ink700} />
              <Text style={st.actionText}>Changes</Text>
            </Pressable>
          </View>
        )
      ) : canWithdraw ? (
        <Pressable accessibilityRole="button" disabled={busy} onPress={withdraw} style={st.withdraw}>
          <Undo2 size={14} color={colors.ink500} />
          <Text style={st.withdrawText}>Withdraw request</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const num = (v: string) => {
  const t = v.replace(/[,\s₹]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
};

/** "25-11-2026" or "25/11/2026" -> "2026-11-25"; null when empty; NaN-like "" when invalid. */
function parseDate(v: string): string | null | false {
  const t = v.trim();
  if (!t) return null;
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (!m) return false;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return false;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const DUE = [
  { label: "No deadline", at: () => null },
  { label: "Today 7 PM", at: () => { const d = new Date(); d.setHours(19, 0, 0, 0); return d; } },
  { label: "Tomorrow", at: () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(19, 0, 0, 0); return d; } },
  { label: "In 3 days", at: () => { const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(19, 0, 0, 0); return d; } },
  { label: "In a week", at: () => { const d = new Date(); d.setDate(d.getDate() + 7); d.setHours(19, 0, 0, 0); return d; } },
] as const;

/**
 * Request approval / share a bill or document in a chat. Posted as a message (summary + files)
 * linked to an approval record; the people picked approve. Same rules as the website.
 */
export function ApprovalSheet({
  visible,
  onClose,
  initialKind,
  members,
  maxBytes,
  send,
  onCreated,
}: {
  visible: boolean;
  onClose: () => void;
  initialKind: ApprovalKind;
  /** People in this chat other than me (approver choices). */
  members: Person[];
  maxBytes: number;
  send: (input: SendInput) => Promise<string>;
  onCreated: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [kind, setKind] = useState<ApprovalKind>(initialKind);
  const [needsApproval, setNeedsApproval] = useState(true);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [amount, setAmount] = useState("");
  const [tax, setTax] = useState("");
  const [vendor, setVendor] = useState("");
  const [billNumber, setBillNumber] = useState("");
  const [billDate, setBillDate] = useState("");
  const [category, setCategory] = useState("");
  const [project, setProject] = useState("");
  const [due, setDue] = useState(0);
  const [approvers, setApprovers] = useState<string[]>([]);
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Fresh form each time it opens; in a 1:1 chat the other person is the approver.
  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => {
      setKind(initialKind);
      setNeedsApproval(initialKind === "general");
      setTitle("");
      setDetails("");
      setAmount("");
      setTax("");
      setVendor("");
      setBillNumber("");
      setBillDate("");
      setCategory("");
      setProject("");
      setDue(0);
      setApprovers(members.length === 1 ? [members[0]!.id] : []);
      setFiles([]);
      setError(null);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when it opens
  }, [visible]);

  const approvalOn = kind === "general" || needsApproval;

  function addFiles(list: LocalFile[]) {
    const ok = list.filter((f) => {
      if (f.size > maxBytes) {
        Alert.alert("File too large", `"${f.name}" is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`);
        return false;
      }
      return true;
    });
    setFiles((cur) => [...cur, ...ok].slice(0, 10));
  }

  async function pickPhoto(camera: boolean) {
    if (camera) {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return Alert.alert("Camera access needed", "Allow camera access for Diwakar Connect in your phone's settings.");
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.8, allowsMultipleSelection: !camera, selectionLimit: 10 };
    const res = camera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (res.canceled) return;
    addFiles(res.assets.map((a, i) => ({ uri: a.uri, name: a.fileName ?? `Bill ${new Date().toISOString().slice(0, 10)} ${i + 1}.jpg`, mimeType: a.mimeType ?? "image/jpeg", size: a.fileSize ?? 1 })));
  }

  async function pickDocument() {
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (res.canceled) return;
    addFiles(res.assets.map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType ?? "application/octet-stream", size: a.size ?? 1 })));
  }

  async function submit() {
    setError(null);
    const a = num(amount);
    const g = num(tax);
    const bd = parseDate(billDate);
    if (!title.trim()) return setError("Add a short title.");
    if (Number.isNaN(a) || Number.isNaN(g)) return setError("Amounts must be numbers, e.g. 48500 or 48,500.50.");
    if (kind === "bill" && bd === false) return setError("Write the bill date as DD-MM-YYYY, e.g. 25-11-2026.");
    if (approvalOn && approvers.length === 0) return setError("Choose who should approve.");
    if (kind === "document" && files.length === 0) return setError("Attach the document.");
    setBusy(true);
    let messageId: string | null = null;
    try {
      const body = summaryText(kind, title.trim(), a === null && g === null ? null : (a ?? 0) + (g ?? 0), approvalOn);
      messageId = await send({ body, mentions: [], replyToId: null, files });
      const dueAt = approvalOn ? DUE[due]!.at() : null;
      const { error: e } = await supabase.rpc("create_approval_request", {
        p_message_id: messageId,
        p_kind: kind,
        p_title: title.trim(),
        p_approver_ids: approvalOn ? approvers : [],
        p_details: details.trim() || null,
        p_amount: kind === "document" ? null : a,
        p_tax_amount: kind === "bill" ? g : null,
        p_vendor: kind === "bill" ? vendor.trim() || null : null,
        p_bill_number: kind === "bill" ? billNumber.trim() || null : null,
        p_bill_date: kind === "bill" && bd ? bd : null,
        p_project: project.trim() || null,
        p_category: kind === "bill" ? category || null : null,
        p_due_at: dueAt ? dueAt.toISOString() : null,
      });
      if (e) throw e;
      onCreated();
      onClose();
    } catch (e) {
      // Don't leave a half-made request behind.
      if (messageId) await supabase.from("messages").update({ deleted_at: new Date().toISOString() } as never).eq("id", messageId);
      const err = e as { message?: string; code?: string };
      setError(missingFn(err) ? "Approvals need the latest database update. Ask your administrator to apply it." : friendlyError(err, "Couldn't send the request."));
    } finally {
      setBusy(false);
    }
  }

  const heading = kind === "general" ? "Request approval" : kind === "bill" ? "Share a bill" : "Share a document";

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.white }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={[st.sheetHead, { paddingTop: Platform.OS === "android" ? Math.max(insets.top, 12) : 12 }]}>
          <IconButton label="Cancel" onPress={onClose}>
            <X size={22} color={colors.ink600} />
          </IconButton>
          <Text style={st.sheetTitle}>{heading}</Text>
          <View style={{ width: 44 }} />
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
          <View style={st.segment}>
            {(["general", "bill", "document"] as const).map((k) => (
              <Pressable
                key={k}
                accessibilityRole="radio"
                accessibilityState={{ checked: kind === k }}
                onPress={() => {
                  setKind(k);
                  setNeedsApproval(k === "general" ? true : needsApproval);
                }}
                style={[st.segmentItem, kind === k && st.segmentOn]}
              >
                <Text style={[st.segmentText, kind === k && { color: colors.brand800 }]}>{k === "general" ? "Approval" : k === "bill" ? "Bill" : "Document"}</Text>
              </Pressable>
            ))}
          </View>
          {error ? <Text style={st.error}>{error}</Text> : null}

          <Labeled label="Title">
            <TextInput value={title} onChangeText={setTitle} maxLength={160} placeholder={kind === "bill" ? "e.g. Cement purchase - Bhojusar site" : kind === "document" ? "e.g. Inverter warranty agreement" : "e.g. Leave on 4-5 December"} placeholderTextColor={colors.ink400} style={st.input} />
          </Labeled>
          <Labeled label="Description" optional>
            <TextInput value={details} onChangeText={setDetails} maxLength={2000} multiline placeholder={kind === "bill" ? "What was bought, for which site, and why" : kind === "document" ? "What this document is and what should be checked" : "Describe what this approval is for"} placeholderTextColor={colors.ink400} style={[st.input, { height: 84, textAlignVertical: "top", paddingTop: 10 }]} />
          </Labeled>

          {kind !== "document" ? (
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Labeled label="Amount (₹)" optional={kind === "general"} style={{ flex: 1 }}>
                <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={colors.ink400} style={st.input} />
              </Labeled>
              {kind === "bill" ? (
                <Labeled label="GST (₹)" optional style={{ flex: 1 }}>
                  <TextInput value={tax} onChangeText={setTax} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={colors.ink400} style={st.input} />
                </Labeled>
              ) : null}
            </View>
          ) : null}

          {kind === "bill" ? (
            <>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Labeled label="Vendor" optional style={{ flex: 1 }}>
                  <TextInput value={vendor} onChangeText={setVendor} maxLength={120} style={st.input} />
                </Labeled>
                <Labeled label="Bill number" optional style={{ flex: 1 }}>
                  <TextInput value={billNumber} onChangeText={setBillNumber} maxLength={60} style={st.input} />
                </Labeled>
              </View>
              <Labeled label="Bill date" optional>
                <TextInput value={billDate} onChangeText={setBillDate} placeholder="DD-MM-YYYY" placeholderTextColor={colors.ink400} keyboardType="numbers-and-punctuation" maxLength={10} style={st.input} />
              </Labeled>
              <Labeled label="Category" optional>
                <View style={st.chips}>
                  {CATEGORIES.map((c) => (
                    <Pressable key={c} accessibilityRole="radio" accessibilityState={{ checked: category === c }} onPress={() => setCategory(category === c ? "" : c)} style={[st.pick, category === c && st.pickOn]}>
                      <Text style={[st.pickText, category === c && { color: colors.brand800 }]}>{c}</Text>
                    </Pressable>
                  ))}
                </View>
              </Labeled>
            </>
          ) : null}

          {kind !== "document" ? (
            <Labeled label="Project / site" optional>
              <TextInput value={project} onChangeText={setProject} maxLength={120} style={st.input} />
            </Labeled>
          ) : null}

          <Labeled label={kind === "bill" ? "Bill (photo or PDF)" : kind === "document" ? "Document" : "Attachments"} optional={kind !== "document"}>
            {files.map((f, i) => (
              <View key={`${f.uri}-${i}`} style={st.file}>
                <Paperclip size={14} color={colors.ink400} />
                <Text style={st.fileName} numberOfLines={1}>{f.name}</Text>
                <Pressable accessibilityLabel={`Remove ${f.name}`} hitSlop={8} onPress={() => setFiles(files.filter((_, j) => j !== i))}>
                  <X size={16} color={colors.ink500} />
                </Pressable>
              </View>
            ))}
            <View style={st.chips}>
              <Pressable accessibilityRole="button" onPress={() => void pickPhoto(true)} style={st.pick}>
                <Text style={st.pickText}>Take photo</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => void pickPhoto(false)} style={st.pick}>
                <Text style={st.pickText}>Gallery</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => void pickDocument()} style={st.pick}>
                <Text style={st.pickText}>PDF / file</Text>
              </Pressable>
            </View>
          </Labeled>

          {kind !== "general" ? (
            <View style={st.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={st.switchLabel}>Needs approval</Text>
                <Text style={st.switchHint}>Ask people in this chat to approve it. Turn off to just share it.</Text>
              </View>
              <Switch value={needsApproval} onValueChange={setNeedsApproval} trackColor={{ true: colors.brand600 }} accessibilityLabel="Needs approval" />
            </View>
          ) : null}

          {approvalOn ? (
            <>
              <Labeled label="Who should approve">
                {members.length === 0 ? (
                  <Text style={st.switchHint}>There&apos;s no one else in this chat to approve it.</Text>
                ) : (
                  <View style={st.people}>
                    {members.map((p) => {
                      const on = approvers.includes(p.id);
                      return (
                        <Pressable
                          key={p.id}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: on }}
                          onPress={() => setApprovers(on ? approvers.filter((x) => x !== p.id) : [...approvers, p.id].slice(0, 10))}
                          style={[st.person, on && { backgroundColor: colors.brand50 }]}
                        >
                          <Avatar name={p.display_name} path={p.avatar_path} userId={p.id} size="sm" />
                          <View style={{ flex: 1 }}>
                            <Text style={st.personName} numberOfLines={1}>{p.display_name}</Text>
                            {p.title ? <Text style={st.switchHint} numberOfLines={1}>{p.title}</Text> : null}
                          </View>
                          <View style={[st.box, on && { backgroundColor: colors.brand600, borderColor: colors.brand600 }]}>{on ? <Check size={14} color={colors.white} /> : null}</View>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </Labeled>
              <Labeled label="Needed by" optional>
                <View style={st.chips}>
                  {DUE.map((d, i) => (
                    <Pressable key={d.label} accessibilityRole="radio" accessibilityState={{ checked: due === i }} onPress={() => setDue(i)} style={[st.pick, due === i && st.pickOn]}>
                      <Text style={[st.pickText, due === i && { color: colors.brand800 }]}>{d.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </Labeled>
            </>
          ) : null}
        </ScrollView>
        <View style={{ padding: 16, paddingBottom: Math.max(insets.bottom, 16), borderTopWidth: 1, borderTopColor: colors.line }}>
          <Button title={approvalOn ? "Send for approval" : "Share"} onPress={() => void submit()} loading={busy} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Labeled({ label, optional, style, children }: { label: string; optional?: boolean; style?: object; children: React.ReactNode }) {
  return (
    <View style={[{ gap: 6 }, style]}>
      <Text style={st.label}>
        {label}
        {optional ? <Text style={{ fontWeight: "400", color: colors.ink400 }}>  optional</Text> : null}
      </Text>
      {children}
    </View>
  );
}

const st = StyleSheet.create({
  card: { width: 290, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderBottomWidth: 1, borderBottomColor: colors.line },
  headIcon: { width: 30, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  kicker: { fontSize: 10, fontWeight: "700", color: colors.ink500, letterSpacing: 0.4 },
  title: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  chip: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  chipText: { fontSize: 11, fontWeight: "800" },
  rows: { paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
  row: { flexDirection: "row", gap: 10 },
  rowKey: { width: 92, fontSize: 13, color: colors.ink500 },
  rowVal: { flex: 1, fontSize: 13, fontWeight: "600", color: colors.ink900 },
  details: { paddingHorizontal: 12, paddingBottom: 8, fontSize: 13, color: colors.ink700 },
  foot: { borderTopWidth: 1, borderTopColor: colors.line, paddingHorizontal: 12, paddingVertical: 8, gap: 3 },
  footText: { fontSize: 12, color: colors.ink600 },
  actions: { flexDirection: "row", gap: 6, borderTopWidth: 1, borderTopColor: colors.line, padding: 10 },
  action: { flex: 1, height: 38, borderRadius: 10, borderWidth: 1, borderColor: colors.line, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  actionText: { fontSize: 13, fontWeight: "700", color: colors.ink700 },
  noteBox: { borderTopWidth: 1, borderTopColor: colors.line, padding: 10, gap: 8 },
  noteInput: { minHeight: 60, borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, color: colors.ink900, textAlignVertical: "top" },
  withdraw: { flexDirection: "row", alignItems: "center", alignSelf: "flex-end", gap: 4, borderTopWidth: 1, borderTopColor: colors.line, paddingHorizontal: 12, paddingVertical: 8, width: "100%", justifyContent: "flex-end" },
  withdrawText: { fontSize: 12, fontWeight: "600", color: colors.ink500 },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  sheetTitle: { fontSize: 17, fontWeight: "700", color: colors.ink900 },
  segment: { flexDirection: "row", backgroundColor: colors.ink100, borderRadius: 12, padding: 3 },
  segmentItem: { flex: 1, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  segmentOn: { backgroundColor: colors.white },
  segmentText: { fontSize: 14, fontWeight: "700", color: colors.ink600 },
  error: { color: colors.danger600, backgroundColor: colors.danger50, borderRadius: 10, padding: 10, fontSize: 14 },
  label: { fontSize: 14, fontWeight: "600", color: colors.ink800 },
  input: { height: 46, borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, fontSize: 16, color: colors.ink900, backgroundColor: colors.white },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pick: { paddingHorizontal: 14, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  pickOn: { backgroundColor: colors.brand50, borderColor: colors.brand300 },
  pickText: { fontSize: 14, fontWeight: "600", color: colors.ink700 },
  file: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  fileName: { flex: 1, fontSize: 14, color: colors.ink800 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  switchLabel: { fontSize: 15, fontWeight: "600", color: colors.ink900 },
  switchHint: { fontSize: 12, color: colors.ink500 },
  people: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 4, gap: 2 },
  person: { flexDirection: "row", alignItems: "center", gap: 10, padding: 8, borderRadius: 10 },
  personName: { fontSize: 15, fontWeight: "600", color: colors.ink900 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: colors.ink300, alignItems: "center", justifyContent: "center" },
});
