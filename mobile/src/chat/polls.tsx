import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BarChart3, Check, Lock, Plus, X } from "lucide-react-native";
import type { Tables } from "@/lib/database.types";
import { fullDateTime } from "@/lib/format";
import { newId } from "@/lib/storage";
import { reuseRows, useCachedState } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import type { Person } from "@/providers/people";
import { Button, IconButton } from "@/components/ui";
import { colors } from "@/theme";

export type PollOption = Tables<"poll_options"> & { votes: number; mine: boolean; voterIds: string[] | null };
export type PollView = Tables<"polls"> & { options: PollOption[]; closed: boolean };

const missingFn = (e: { message?: string; code?: string } | null | undefined) => /function .* does not exist|could not find the function|PGRST202/i.test(`${e?.message ?? ""} ${e?.code ?? ""}`);

const NO_POLLS: PollView[] = [];

/** The polls of one conversation with live results (shown as cards in the chat). */
export function useConversationPolls(conversationId: string) {
  const [items, setItems] = useCachedState<PollView[]>(`conv-polls:${conversationId}`, NO_POLLS);
  const [available, setAvailable] = useState(true);

  const load = useCallback(async () => {
    const { data: polls, error } = await supabase.from("polls").select("*").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(300);
    if (error) {
      // Before the polls database update is applied the table doesn't exist.
      if (/polls|does not exist|schema cache/i.test(error.message)) setAvailable(false);
      return;
    }
    const ids = (polls ?? []).map((p) => p.id);
    let options: Tables<"poll_options">[] = [];
    let results: { option_id: string; votes: number; mine: boolean; voter_ids: string[] | null }[] = [];
    if (ids.length) {
      const [o, r] = await Promise.all([supabase.from("poll_options").select("*").in("poll_id", ids).order("position"), supabase.rpc("poll_results", { p_poll_ids: ids })]);
      options = o.data ?? [];
      results = r.data ?? [];
    }
    const res = new Map(results.map((r) => [r.option_id, r]));
    const now = Date.now();
    const views = (polls ?? []).map((p) => ({
      ...p,
      closed: !!p.closed_at || (!!p.closes_at && new Date(p.closes_at).getTime() <= now),
      options: options
        .filter((o) => o.poll_id === p.id)
        .map((o) => ({ ...o, votes: res.get(o.id)?.votes ?? 0, mine: res.get(o.id)?.mine ?? false, voterIds: res.get(o.id)?.voter_ids ?? null })),
    }));
    setItems((prev) => reuseRows(prev, views, (v) => v.id));
    setAvailable(true);
  }, [conversationId, setItems]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    // Every vote touches the poll row, so this one subscription keeps results live.
    const channel = supabase
      .channel(`polls:${conversationId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "polls", filter: `conversation_id=eq.${conversationId}` }, () => void load())
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [conversationId, load]);

  const byMessage = useMemo(() => new Map(items.filter((i) => i.message_id).map((i) => [i.message_id!, i])), [items]);
  return { byMessage, available, reload: load };
}

/** A poll inside a message bubble: tap an option to vote; live bars and counts. */
export function PollCard({ poll: p, me, isAdmin, people, onChanged }: { poll: PollView; me: string; isAdmin: boolean; people: Map<string, Person>; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const mine = p.options.filter((o) => o.mine).map((o) => o.id);
  const total = p.options.reduce((n, o) => n + o.votes, 0);
  const voted = mine.length > 0;
  const showResults = voted || p.closed || p.creator_id === me;
  const canClose = !p.closed && (p.creator_id === me || isAdmin);
  const nameOf = (id: string) => (id === me ? "You" : (people.get(id)?.display_name ?? "Someone"));

  async function vote(optionId: string) {
    if (p.closed || busy) return;
    const next = p.allow_multiple ? (mine.includes(optionId) ? mine.filter((x) => x !== optionId) : [...mine, optionId]) : mine.includes(optionId) ? [] : [optionId];
    setBusy(true);
    const { error } = await supabase.rpc("vote_poll", { p_poll_id: p.id, p_option_ids: next });
    setBusy(false);
    if (error) return Alert.alert("Vote not saved", friendlyError(error));
    onChanged();
  }

  function close() {
    Alert.alert("Close this poll?", "Nobody can vote after that.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Close poll",
        style: "destructive",
        onPress: async () => {
          const { error } = await supabase.rpc("close_poll", { p_poll_id: p.id });
          if (error) return Alert.alert("Couldn't close the poll", friendlyError(error));
          onChanged();
        },
      },
    ]);
  }

  return (
    <View style={st.card}>
      <View style={st.head}>
        <View style={st.headIcon}>
          <BarChart3 size={16} color={colors.white} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={st.kicker}>
            POLL{p.anonymous ? " · ANONYMOUS" : ""}
            {p.allow_multiple ? " · SEVERAL ANSWERS" : ""}
          </Text>
          <Text style={st.question}>{p.question}</Text>
        </View>
        {p.closed ? (
          <View style={st.closed}>
            <Lock size={11} color={colors.ink600} />
            <Text style={st.closedText}>Closed</Text>
          </View>
        ) : null}
      </View>
      <View style={{ padding: 10, gap: 6 }}>
        {p.options.map((o) => {
          const pct = total ? Math.round((o.votes / total) * 100) : 0;
          return (
            <Pressable
              key={o.id}
              accessibilityRole={p.allow_multiple ? "checkbox" : "radio"}
              accessibilityState={{ checked: o.mine, disabled: p.closed || busy }}
              accessibilityLabel={o.label}
              disabled={p.closed || busy}
              onPress={() => void vote(o.id)}
              style={[st.option, o.mine && { borderColor: "#2B4C9B80" }]}
            >
              {showResults ? <View style={[st.bar, { width: `${pct}%`, backgroundColor: o.mine ? "#DCE6FF" : colors.ink100 }]} /> : null}
              <View style={st.optionRow}>
                <View style={[st.tick, { borderRadius: p.allow_multiple ? 4 : 9 }, o.mine && { backgroundColor: "#2B4C9B", borderColor: "#2B4C9B" }]}>{o.mine ? <Check size={12} color={colors.white} /> : null}</View>
                <Text style={st.optionLabel}>{o.label}</Text>
                {showResults ? (
                  <Text style={st.pct}>
                    {pct}% · {o.votes}
                  </Text>
                ) : null}
              </View>
              {showResults && o.voterIds?.length ? (
                <Text style={st.voters} numberOfLines={1}>
                  {o.voterIds.map(nameOf).join(", ")}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <View style={st.foot}>
        <Text style={st.footText}>
          {p.vote_count} {p.vote_count === 1 ? "person" : "people"} voted
          {p.closed ? (p.closed_at ? ` · closed ${fullDateTime(p.closed_at)}` : "") : p.closes_at ? ` · closes ${fullDateTime(p.closes_at)}` : ""}
          {!p.closed && !voted ? " · tap to vote" : !p.closed && voted ? " · tap again to change" : ""}
        </Text>
        {canClose ? (
          <Pressable accessibilityRole="button" onPress={close} hitSlop={8}>
            <Text style={st.closeBtn}>Close poll</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const CLOSES = [
  { label: "Never", hours: 0 },
  { label: "1 hour", hours: 1 },
  { label: "1 day", hours: 24 },
  { label: "1 week", hours: 168 },
] as const;

/** Create a poll: posted as a message (the question) with the poll linked to it. */
export function PollSheet({ visible, onClose, conversationId, me, onCreated }: { visible: boolean; onClose: () => void; conversationId: string; me: string; onCreated: () => void }) {
  const insets = useSafeAreaInsets();
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [closesIn, setClosesIn] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function reset() {
    setQuestion("");
    setOptions(["", ""]);
    setMultiple(false);
    setAnonymous(false);
    setClosesIn(0);
    setError(null);
  }

  async function submit() {
    setError(null);
    const opts = options.map((o) => o.trim()).filter(Boolean);
    if (!question.trim()) return setError("Write the question.");
    if (opts.length < 2) return setError("Add at least two options.");
    if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) return setError("Options must be different.");
    setBusy(true);
    const id = newId();
    try {
      const { error: me1 } = await supabase.from("messages").insert({ id, conversation_id: conversationId, sender_id: me, body: `📊 Poll: ${question.trim()}`, reply_to_id: null, mentions: [] } as never);
      if (me1) throw me1;
      const { error: e } = await supabase.rpc("create_poll", {
        p_message_id: id,
        p_question: question.trim(),
        p_options: opts,
        p_allow_multiple: multiple,
        p_anonymous: anonymous,
        p_closes_at: closesIn ? new Date(Date.now() + closesIn * 3_600_000).toISOString() : null,
      });
      if (e) {
        await supabase.from("messages").update({ deleted_at: new Date().toISOString() } as never).eq("id", id);
        throw e;
      }
      reset();
      onCreated();
      onClose();
    } catch (e) {
      const err = e as { message?: string; code?: string };
      setError(missingFn(err) ? "Polls need the latest database update. Ask your administrator to apply it." : friendlyError(err, "Couldn't post the poll."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.white }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={[st.sheetHead, { paddingTop: Platform.OS === "android" ? Math.max(insets.top, 12) : 12 }]}>
          <IconButton label="Cancel" onPress={onClose}>
            <X size={22} color={colors.ink600} />
          </IconButton>
          <Text style={st.sheetTitle}>Create a poll</Text>
          <View style={{ width: 44 }} />
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
          {error ? <Text style={st.error}>{error}</Text> : null}
          <View style={{ gap: 6 }}>
            <Text style={st.label}>Question</Text>
            <TextInput value={question} onChangeText={setQuestion} maxLength={300} placeholder="e.g. Which day suits the site visit?" placeholderTextColor={colors.ink400} style={st.input} accessibilityLabel="Question" />
          </View>
          <View style={{ gap: 8 }}>
            <Text style={st.label}>Options</Text>
            {options.map((o, i) => (
              <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <TextInput
                  value={o}
                  maxLength={120}
                  placeholder={`Option ${i + 1}`}
                  placeholderTextColor={colors.ink400}
                  accessibilityLabel={`Option ${i + 1}`}
                  onChangeText={(v) => setOptions(options.map((x, j) => (j === i ? v : x)))}
                  style={[st.input, { flex: 1 }]}
                />
                {options.length > 2 ? (
                  <IconButton label={`Remove option ${i + 1}`} onPress={() => setOptions(options.filter((_, j) => j !== i))}>
                    <X size={18} color={colors.ink400} />
                  </IconButton>
                ) : null}
              </View>
            ))}
            {options.length < 10 ? (
              <Pressable accessibilityRole="button" onPress={() => setOptions([...options, ""])} style={st.addOpt}>
                <Plus size={18} color={colors.brand700} />
                <Text style={st.addOptText}>Add option</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={st.switches}>
            <View style={st.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={st.switchLabel}>Allow several answers</Text>
                <Text style={st.switchHint}>People can pick more than one option.</Text>
              </View>
              <Switch value={multiple} onValueChange={setMultiple} trackColor={{ true: colors.brand600 }} accessibilityLabel="Allow several answers" />
            </View>
            <View style={[st.switchRow, { borderTopWidth: 1, borderTopColor: colors.line }]}>
              <View style={{ flex: 1 }}>
                <Text style={st.switchLabel}>Anonymous</Text>
                <Text style={st.switchHint}>Show only the totals, not who voted for what.</Text>
              </View>
              <Switch value={anonymous} onValueChange={setAnonymous} trackColor={{ true: colors.brand600 }} accessibilityLabel="Anonymous" />
            </View>
          </View>
          <View style={{ gap: 8 }}>
            <Text style={st.label}>Closes</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {CLOSES.map((c) => (
                <Pressable key={c.label} accessibilityRole="radio" accessibilityState={{ checked: closesIn === c.hours }} onPress={() => setClosesIn(c.hours)} style={[st.chip, closesIn === c.hours && st.chipOn]}>
                  <Text style={[st.chipText, closesIn === c.hours && { color: colors.brand800 }]}>{c.label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </ScrollView>
        <View style={{ padding: 16, paddingBottom: Math.max(insets.bottom, 16), borderTopWidth: 1, borderTopColor: colors.line }}>
          <Button title="Post poll" onPress={() => void submit()} loading={busy} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const st = StyleSheet.create({
  card: { width: 280, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 10, backgroundColor: "#F1F5FF", borderBottomWidth: 1, borderBottomColor: colors.line },
  headIcon: { width: 30, height: 30, borderRadius: 8, backgroundColor: "#2B4C9B", alignItems: "center", justifyContent: "center" },
  kicker: { fontSize: 10, fontWeight: "700", color: "#2B4C9B", letterSpacing: 0.4 },
  question: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  closed: { flexDirection: "row", alignItems: "center", gap: 3, backgroundColor: colors.ink100, borderRadius: 10, paddingHorizontal: 7, paddingVertical: 2 },
  closedText: { fontSize: 11, fontWeight: "700", color: colors.ink600 },
  option: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 9, overflow: "hidden" },
  bar: { position: "absolute", top: 0, bottom: 0, left: 0 },
  optionRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  tick: { width: 18, height: 18, borderWidth: 1.5, borderColor: colors.ink300, backgroundColor: colors.white, alignItems: "center", justifyContent: "center" },
  optionLabel: { flex: 1, fontSize: 14, fontWeight: "600", color: colors.ink900 },
  pct: { fontSize: 12, fontWeight: "700", color: colors.ink600 },
  voters: { fontSize: 11, color: colors.ink500, marginTop: 2, paddingLeft: 26 },
  foot: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderTopColor: colors.line, paddingHorizontal: 12, paddingVertical: 8 },
  footText: { flex: 1, fontSize: 12, color: colors.ink500 },
  closeBtn: { fontSize: 12, fontWeight: "700", color: colors.ink700 },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  sheetTitle: { fontSize: 17, fontWeight: "700", color: colors.ink900 },
  error: { color: colors.danger600, backgroundColor: "#FEF2F2", borderRadius: 10, padding: 10, fontSize: 14 },
  label: { fontSize: 14, fontWeight: "600", color: colors.ink800 },
  input: { height: 46, borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, fontSize: 16, color: colors.ink900, backgroundColor: colors.white },
  addOpt: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 6 },
  addOptText: { fontSize: 15, fontWeight: "600", color: colors.brand700 },
  switches: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12 },
  switchLabel: { fontSize: 15, fontWeight: "600", color: colors.ink900 },
  switchHint: { fontSize: 12, color: colors.ink500 },
  chip: { paddingHorizontal: 14, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  chipOn: { backgroundColor: colors.brand50, borderColor: colors.brand300 },
  chipText: { fontSize: 14, fontWeight: "600", color: colors.ink700 },
});
