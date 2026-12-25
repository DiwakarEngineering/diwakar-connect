import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { CalendarCheck } from "lucide-react-native";
import { useCachedState } from "@/lib/session-cache";
import { supabase } from "@/lib/supabase";
import { colors } from "@/theme";
import { attendanceView, indiaDay, markLabel, type AttendanceMark, type AttendanceView, type ChannelAttendance } from "./attendance-logic";

/** Before the first answer; null = this channel has no attendance (most channels). */
type Known = ChannelAttendance | null | undefined;

/**
 * Attendance in a channel: my day, and the marks on messages. Asks again when a new
 * message is saved (newestId) or older ones are loaded (oldestAt), but only in the attendance channel.
 * The server marks attendance when the message arrives; the app only shows it.
 */
export function useChannelAttendance(conversationId: string, isChannel: boolean, newestId: string | undefined, oldestAt: string | undefined) {
  const [data, setData] = useCachedState<Known>(`conv-attendance:${conversationId}`, undefined);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(async () => {
    const { data: answer, error } = await supabase.rpc("get_channel_attendance", { p_conversation_id: conversationId, p_since: oldestAt ?? null });
    if (error) {
      // Before the attendance database update is applied the function doesn't exist: no attendance.
      if (error.code === "PGRST202") setData(null);
      return;
    }
    setData(answer as ChannelAttendance | null);
    setNow(Date.now());
  }, [conversationId, oldestAt, setData]);

  // Once when the channel opens, whatever it was last time.
  const [asked, setAsked] = useState(false);
  const on = !!data;
  useEffect(() => {
    if (!isChannel || (asked && !on)) return;
    const t = setTimeout(
      () => {
        setAsked(true);
        void reload();
      },
      asked ? 300 : 0,
    );
    return () => clearTimeout(t);
    // `asked` and `on` only decide whether to ask; they are not a reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isChannel, newestId, reload]);

  // Keep the bar right as the clock moves (window opens, turns late, closes) and past midnight.
  const day = data?.day;
  useEffect(() => {
    if (!on) return;
    const tick = () => {
      if (AppState.currentState !== "active") return;
      setNow(Date.now());
      if (day !== indiaDay(Date.now())) void reload();
    };
    const id = setInterval(tick, 20_000);
    const sub = AppState.addEventListener("change", tick);
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [day, on, reload]);

  const marks = useMemo(() => new Map<string, AttendanceMark>((data?.marks ?? []).map((m) => [m.message_id, m])), [data]);
  const markFor = useCallback(
    (messageId: string) => {
      const m = marks.get(messageId);
      return m ? { label: markLabel(m), late: m.mark === "late" } : null;
    },
    [marks],
  );
  return { view: data ? attendanceView(data, now) : null, markFor };
}

/** Above the messages in the attendance channel: my day, and one button to mark it. */
export function AttendanceBar({ view, canPost, onMark }: { view: AttendanceView; canPost: boolean; onMark: (action: "in" | "out") => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const action = canPost ? view.action : null;
  const mark = () => {
    if (!action || busy) return;
    setBusy(true);
    // The button goes away once the mark is back from the server; until then it can't be pressed twice.
    void onMark(action).then(
      () => setTimeout(() => setBusy(false), 1500),
      () => setBusy(false),
    );
  };
  return (
    <View style={st.bar}>
      <CalendarCheck size={18} color={colors.brand700} />
      <Text accessibilityLiveRegion="polite" style={[st.text, { color: view.tone === "good" ? colors.success600 : view.tone === "warn" ? colors.warning600 : colors.ink700 }]}>
        {view.text}
      </Text>
      {action ? (
        <Pressable accessibilityRole="button" accessibilityState={{ busy, disabled: busy }} disabled={busy} onPress={mark} style={({ pressed }) => [st.button, (pressed || busy) && { opacity: 0.7 }]}>
          {busy ? <ActivityIndicator size="small" color={colors.white} /> : <Text style={st.buttonText}>{action === "in" ? "Mark attendance" : "Check out"}</Text>}
        </Pressable>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line, backgroundColor: colors.brand50 },
  text: { flex: 1, fontSize: 14, fontWeight: "600" },
  button: { minHeight: 40, minWidth: 96, alignItems: "center", justifyContent: "center", borderRadius: 20, paddingHorizontal: 16, backgroundColor: colors.brand600 },
  buttonText: { fontSize: 14, fontWeight: "700", color: colors.white },
});
