/** Attendance from chat: what to show for the day. The database decides and stores; this only explains. */

export type AttendanceMark = { message_id: string; mark: "present" | "late" | "out"; at: string; minutes: number | null };
export type AttendanceStatus = "present" | "late" | "leave" | "absent";
export type ChannelAttendance = {
  /** India date (YYYY-MM-DD) the answer is for. */
  day: string;
  day_off: "holiday" | "weekly_off" | null;
  /** India times, "HH:MM". */
  checkin_from: string;
  present_until: string;
  late_until: string;
  checkout_from: string | null;
  checkout_until: string | null;
  can_manage: boolean;
  mine: { status: AttendanceStatus; check_in_at: string | null; check_out_at: string | null } | null;
  marks: AttendanceMark[];
};

export const STATUS_LABEL: Record<AttendanceStatus, string> = { present: "Present", late: "Late", leave: "Leave", absent: "Absent" };

// India has one time zone and no daylight saving, so the office's time doesn't depend on the device's settings.
const IST_MS = 330 * 60_000;
const india = (ms: number) => new Date(ms + IST_MS).toISOString();

/** Today's date in India, "YYYY-MM-DD". */
export const indiaDay = (ms: number) => india(ms).slice(0, 10);

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** "09:05" as "9:05 AM". */
export function clock(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 || 12}:${hhmm.slice(3, 5)} ${h < 12 ? "AM" : "PM"}`;
}

/** The India time of a moment, "9:42 AM". */
export const clockAt = (iso: string) => clock(india(new Date(iso).getTime()).slice(11, 16));

export const hours = (minutes: number) => `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

/** The line under a message that marked attendance. */
export function markLabel(m: AttendanceMark): string {
  if (m.mark === "out") return `Check-out · ${clockAt(m.at)}${m.minutes !== null ? ` · ${hours(m.minutes)}` : ""}`;
  return `${STATUS_LABEL[m.mark]} · ${clockAt(m.at)}`;
}

export type AttendanceView = { text: string; tone: "good" | "warn" | "plain"; action: "in" | "out" | null };

/** What the bar in the attendance channel says now, and which button it offers. */
export function attendanceView(a: ChannelAttendance, now: number): AttendanceView {
  // Past midnight with yesterday's answer still on screen: wait for the new one.
  if (a.day !== indiaDay(now)) return { text: "Updating...", tone: "plain", action: null };
  const t = minutesOf(india(now).slice(11, 16));

  if (a.mine) {
    const { status, check_in_at, check_out_at } = a.mine;
    let text = `Today: ${STATUS_LABEL[status]}`;
    if (check_in_at && (status === "present" || status === "late")) text += ` · in ${clockAt(check_in_at)}`;
    if (check_out_at) text += ` · out ${clockAt(check_out_at)}`;
    const canLeave = !!check_in_at && !check_out_at && !!a.checkout_from && !!a.checkout_until && t >= minutesOf(a.checkout_from) && t <= minutesOf(a.checkout_until);
    return { text, tone: status === "present" ? "good" : status === "late" ? "warn" : "plain", action: canLeave ? "out" : null };
  }
  if (a.day_off) return { text: a.day_off === "holiday" ? "Today is a holiday. No attendance needed." : "Today is a weekly off. No attendance needed.", tone: "plain", action: null };
  if (t < minutesOf(a.checkin_from)) return { text: `Check-in opens at ${clock(a.checkin_from)}`, tone: "plain", action: null };
  if (t <= minutesOf(a.present_until)) return { text: `Not marked yet. Mark by ${clock(a.present_until)} to be Present.`, tone: "warn", action: "in" };
  if (t <= minutesOf(a.late_until)) return { text: `Not marked yet. You'll be marked Late until ${clock(a.late_until)}.`, tone: "warn", action: "in" };
  return { text: `Not marked. Check-in closed at ${clock(a.late_until)}; contact HR if you were at work.`, tone: "warn", action: null };
}
