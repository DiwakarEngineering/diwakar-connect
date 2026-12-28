"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useCachedState } from "@/lib/session-cache";
import { attendanceView, indiaDay, markLabel, noticeMarkLabel, type AttendanceMark, type ChannelAttendance } from "@/lib/attendance";

/** Before the first answer; null = this channel has no attendance (most channels). */
type Known = ChannelAttendance | null | undefined;

/**
 * Attendance in a channel: my day, and the marks on messages. Asks again when a new
 * message is saved (newestId) or older ones are loaded (oldestAt), but only in the attendance channel.
 */
export function useChannelAttendance(conversationId: string, isChannel: boolean, newestId: string | undefined, oldestAt: string | undefined) {
  const [data, setData] = useCachedState<Known>(`attendance:${conversationId}`, undefined);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(async () => {
    const { data: answer, error } = await getSupabaseBrowserClient().rpc("get_channel_attendance", { p_conversation_id: conversationId, p_since: oldestAt ?? null });
    // Before the attendance database update is applied the function doesn't exist: no attendance.
    if (error) return void (error.code === "PGRST202" && setData(null));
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
      if (document.visibilityState !== "visible") return;
      setNow(Date.now());
      if (day !== indiaDay(Date.now())) void reload();
    };
    const id = window.setInterval(tick, 20_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [day, on, reload]);

  const marks = useMemo(() => new Map<string, AttendanceMark>((data?.marks ?? []).map((m) => [m.message_id, m])), [data]);
  const notices = useMemo(() => new Map((data?.notice_marks ?? []).map((n) => [n.message_id, n])), [data]);
  const markFor = useCallback(
    (messageId: string) => {
      const m = marks.get(messageId);
      const n = notices.get(messageId);
      // A notice sent while leaving is the check-out too.
      const label = [n ? noticeMarkLabel(n) : "", m ? markLabel(m) : ""].filter(Boolean).join(" · ");
      return label ? { label, late: m?.mark === "late" || !!n } : null;
    },
    [marks, notices],
  );
  return { attendance: data ?? null, view: data ? attendanceView(data, now) : null, markFor, reload };
}
