import { useMemo, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { Button, IconButton } from "@/components/ui";
import { friendlyError, supabase } from "@/lib/supabase";
import { colors } from "@/theme";
import {
  addDays,
  clock,
  dayText,
  fitTime,
  halfTime,
  indiaDay,
  isLateShift,
  isWorkDay,
  NOTICE_LABEL,
  noticeLabel,
  noticeProblem,
  noticeText,
  noticeTimes,
  rulesOn,
  shortUsed,
  type AttendanceNotice,
  type ChannelAttendance,
  type NoticeDraft,
  type NoticeKind,
} from "./attendance-logic";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Coming late, leaving early, half day or leave: fills in the message, which marks the register when it is posted. */
export function NoticeSheet({ onClose, attendance: a, onSend, onChanged }: { onClose: () => void; attendance: ChannelAttendance; onSend: (body: string) => Promise<unknown>; onChanged: () => Promise<void> }) {
  const insets = useSafeAreaInsets();
  const rules = a.rules!;
  const [today] = useState(() => indiaDay(Date.now()));
  // The next two months' working days.
  const days = useMemo(() => Array.from({ length: 60 }, (_, i) => addDays(today, i)).filter((d) => isWorkDay(rules, d)), [rules, today]);
  const [draft, setDraft] = useState<NoticeDraft>(() => fitTime(rules, { kind: "late_in", day: days[0] ?? today, dayTo: days[0] ?? today, at: "", half: "first", reason: "" }));
  // The late shift has its own hours.
  const mine = rulesOn(rules, draft.day);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<NoticeDraft>) => {
    setError(null);
    setDraft((d) => fitTime(rules, { ...d, ...patch }));
  };
  const left = Math.max(0, rules.short_per_month - shortUsed(a, draft.day));
  const coming = (a.my_notices ?? []).filter((n) => n.day >= today);
  const nameOf = (d: string) => (d === today ? "Today" : d === addDays(today, 1) ? "Tomorrow" : `${WEEKDAYS[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${dayText(d).slice(0, -5)}`);

  async function send() {
    const problem = noticeProblem(a, draft, Date.now());
    if (problem) return setError(problem);
    setBusy("send");
    try {
      await onSend(noticeText(rules, draft));
      onClose();
    } catch (e) {
      setError(friendlyError(e as Error));
      setBusy(null);
    }
  }
  async function cancel(n: AttendanceNotice) {
    setBusy(n.id);
    const { error: e } = await supabase.rpc("cancel_attendance_notice", { p_notice_id: n.id });
    if (e) setError(friendlyError(e));
    else await onChanged();
    setBusy(null);
  }

  const dayChips = (label: string, list: string[], value: string, onPick: (d: string) => void) => (
    <View style={{ gap: 8 }}>
      <Text style={st.label}>{label}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled" accessibilityLabel={label}>
        {list.map((d) => (
          <Chip key={d} label={nameOf(d)} on={value === d} onPress={() => onPick(d)} />
        ))}
      </ScrollView>
    </View>
  );

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.white }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={[st.head, { paddingTop: Platform.OS === "android" ? Math.max(insets.top, 12) : 12 }]}>
          <IconButton label="Close" onPress={onClose}>
            <X size={22} color={colors.ink600} />
          </IconButton>
          <Text style={st.title}>Late, early or leave</Text>
          <View style={{ width: 44 }} />
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 18 }} keyboardShouldPersistTaps="handled">
          {error ? (
            <Text accessibilityLiveRegion="polite" style={st.error}>
              {error}
            </Text>
          ) : null}
          <View style={st.wrap}>
            {(Object.keys(NOTICE_LABEL) as NoticeKind[]).map((k) => (
              <Chip
                key={k}
                label={NOTICE_LABEL[k]}
                on={draft.kind === k}
                onPress={() => set({ kind: k, at: "" })}
              />
            ))}
          </View>
          {dayChips(draft.kind === "leave" ? "First day" : "Day", days, draft.day, (d) => set({ day: d, dayTo: d > draft.dayTo ? d : draft.dayTo }))}
          {draft.kind === "leave" ? (
            dayChips(
              "Last day",
              days.filter((d) => d >= draft.day && d <= addDays(draft.day, 30)),
              draft.dayTo,
              (d) => set({ dayTo: d }),
            )
          ) : draft.kind === "half_day" ? (
            <View style={{ gap: 8 }}>
              <Text style={st.label}>Which half is off</Text>
              <View style={st.wrap}>
                <Chip label={`First half (come at ${clock(halfTime(mine))})`} on={draft.half === "first"} onPress={() => set({ half: "first" })} />
                <Chip label={`Second half (leave at ${clock(halfTime(mine))})`} on={draft.half === "second"} onPress={() => set({ half: "second" })} />
              </View>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              <Text style={st.label}>{draft.kind === "late_in" ? "I will come at" : "I will leave at"}</Text>
              <View style={st.wrap}>
                {noticeTimes(mine, draft.kind).map((t) => (
                  <Chip key={t} label={clock(t)} on={draft.at === t} onPress={() => set({ at: t })} />
                ))}
              </View>
              <Text style={[st.hint, !left && { color: colors.warning600 }]}>
                {left} of {rules.short_per_month} left in {MONTHS[Number(draft.day.slice(5, 7)) - 1]} (coming late and leaving early together)
              </Text>
            </View>
          )}
          {draft.kind !== "leave" && isLateShift(rules, draft.day) ? (
            <Text style={st.hint}>
              You are on the late shift that day, {clock(mine.office_start)} to {clock(mine.office_end)}.
            </Text>
          ) : null}
          <View style={{ gap: 8 }}>
            <Text style={st.label}>Reason (optional)</Text>
            <TextInput value={draft.reason} onChangeText={(reason) => set({ reason })} maxLength={200} placeholder="e.g. Doctor visit" placeholderTextColor={colors.ink400} style={st.input} accessibilityLabel="Reason" />
          </View>
          <View style={st.preview}>
            <Text style={st.hint}>Your message</Text>
            <Text style={st.previewText}>{noticeText(rules, draft)}</Text>
          </View>
          {coming.length ? (
            <View style={{ gap: 4 }}>
              <Text style={st.label}>Already sent</Text>
              {coming.map((n) => (
                <View key={n.id} style={st.row}>
                  <Text style={st.rowText}>
                    {dayText(n.day)} · {noticeLabel(n)}
                  </Text>
                  {n.can_cancel ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Cancel ${NOTICE_LABEL[n.kind].toLowerCase()} on ${dayText(n.day)}`}
                      disabled={!!busy}
                      onPress={() => void cancel(n)}
                      style={st.cancel}
                    >
                      {busy === n.id ? <ActivityIndicator size="small" color={colors.brand700} /> : <Text style={st.cancelText}>Cancel</Text>}
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>
        <View style={{ padding: 16, paddingBottom: Math.max(insets.bottom, 16), borderTopWidth: 1, borderTopColor: colors.line }}>
          <Button title="Send message" onPress={() => void send()} loading={busy === "send"} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: on }} onPress={onPress} style={[st.chip, on && st.chipOn]}>
      <Text style={[st.chipText, on && { color: colors.brand800 }]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  title: { fontSize: 17, fontWeight: "700", color: colors.ink900 },
  error: { color: colors.danger600, backgroundColor: "#FEF2F2", borderRadius: 10, padding: 10, fontSize: 14 },
  label: { fontSize: 14, fontWeight: "600", color: colors.ink800 },
  hint: { fontSize: 13, color: colors.ink500 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { paddingHorizontal: 14, height: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  chipOn: { backgroundColor: colors.brand50, borderColor: colors.brand600 },
  chipText: { fontSize: 14, fontWeight: "600", color: colors.ink700 },
  input: { height: 46, borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, fontSize: 16, color: colors.ink900, backgroundColor: colors.white },
  preview: { backgroundColor: colors.canvas, borderRadius: 12, padding: 12, gap: 4 },
  previewText: { fontSize: 15, color: colors.ink900 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 44, borderBottomWidth: 1, borderBottomColor: colors.line },
  rowText: { flex: 1, fontSize: 14, color: colors.ink800 },
  cancel: { minHeight: 44, minWidth: 64, alignItems: "center", justifyContent: "center" },
  cancelText: { fontSize: 14, fontWeight: "700", color: colors.brand700 },
});
