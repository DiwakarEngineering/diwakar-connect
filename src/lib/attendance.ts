/** Attendance from chat: what to show for the day. The database decides and stores; this only explains. */

export type AttendanceMark = { message_id: string; mark: "present" | "late" | "out"; at: string; minutes: number | null };
export type AttendanceStatus = "present" | "late" | "half_day" | "leave" | "absent";
export type NoticeKind = "late_in" | "early_out" | "half_day" | "leave";
export type Half = "first" | "second";
/** One day of one of my notices; several days of leave share the batch. */
export type AttendanceNotice = { id: string; batch_id: string; day: string; kind: NoticeKind; at: string | null; half: Half | null; can_cancel: boolean };
export type NoticeMark = { message_id: string; kind: NoticeKind; day: string; day_to: string; days?: number; at: string | null; half: Half | null; cancelled: boolean };
export type AttendanceRules = { office_start: string; office_end: string; half_day_at?: string; short_minutes: number; short_per_month: number; work_days: number[]; holidays: string[] };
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
  mine: { status: AttendanceStatus; half_day?: boolean; check_in_at: string | null; check_out_at: string | null } | null;
  marks: AttendanceMark[];
  /** Missing before the attendance notices database update. */
  rules?: AttendanceRules;
  my_notices?: AttendanceNotice[];
  notice_marks?: NoticeMark[];
};

export const STATUS_LABEL: Record<AttendanceStatus, string> = { present: "Present", late: "Late", half_day: "Half day", leave: "Leave", absent: "Absent" };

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

export const NOTICE_LABEL: Record<NoticeKind, string> = { late_in: "Coming late", early_out: "Leaving early", half_day: "Half day", leave: "Leave" };

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-29" as "29 Dec 2026". */
export const dayText = (day: string) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
const shortDay = (day: string) => `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${day}T00:00:00Z`).getUTCDay()]} ${dayText(day).slice(0, -5)}`;

/** "Coming late · 12:00 PM", "Half day · first half off". */
export function noticeLabel(n: { kind: NoticeKind; at: string | null; half: Half | null }): string {
  if (n.kind === "half_day") return `Half day · ${n.half} half off`;
  return NOTICE_LABEL[n.kind] + (n.at ? ` · ${clock(n.at)}` : "");
}
/** The line under the message that gave the notice, with its day or days. */
export function noticeMarkLabel(n: NoticeMark): string {
  const days = n.day_to === n.day ? shortDay(n.day) : n.days === 2 ? `${shortDay(n.day)} and ${shortDay(n.day_to)}` : `${shortDay(n.day)} to ${shortDay(n.day_to)}${n.days ? ` (${n.days} days)` : ""}`;
  return `${noticeLabel(n)} · ${days}${n.cancelled ? " · cancelled" : ""}`;
}

/** Where a half day starts or ends; before that rule existed, the middle of the office day. */
export const halfTime = (r: AttendanceRules) => r.half_day_at ?? hhmm(Math.floor((minutesOf(r.office_start) + minutesOf(r.office_end)) / 2));

/** The times that can be chosen for coming late or leaving early, every 15 minutes. */
export function noticeTimes(r: AttendanceRules, kind: NoticeKind): string[] {
  const start = kind === "late_in" ? minutesOf(r.office_start) : minutesOf(r.office_end) - r.short_minutes;
  const out: string[] = [];
  for (let m = 0; m <= r.short_minutes; m += 15) out.push(hhmm(start + m));
  return kind === "late_in" ? out.slice(1) : out.filter((t) => t < r.office_end);
}

export const isWorkDay = (r: AttendanceRules, day: string) => r.work_days.includes(new Date(`${day}T00:00:00Z`).getUTCDay() || 7) && !r.holidays.includes(day);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** How often I came late or left early in the month of a day, by the notices given. */
export const shortUsed = (a: ChannelAttendance, day: string) => (a.my_notices ?? []).filter((n) => (n.kind === "late_in" || n.kind === "early_out") && n.day.slice(0, 7) === day.slice(0, 7)).length;

/** "28 and 29 Dec 2026", "28 to 31 Dec 2026", "31 Dec 2026 and 1 Jan 2027". */
export function daysText(day: string, dayTo: string): string {
  if (dayTo <= day) return dayText(day);
  const first = day.slice(0, 7) === dayTo.slice(0, 7) ? String(Number(day.slice(8))) : dayText(day);
  return `${first} ${dayTo === addDays(day, 1) ? "and" : "to"} ${dayText(dayTo)}`;
}

/** The same time on a shift that starts at another hour: 11:00 is 13:00 when it starts two hours later. */
export const shiftTime = (t: string, from: string, to: string) => hhmm(minutesOf(t) + minutesOf(to) - minutesOf(from));

export type NoticeDraft = { kind: NoticeKind; day: string; dayTo: string; at: string; half: Half; reason: string };

/** The message to post. The database reads the same words (parse_attendance_notice). */
export function noticeText(r: AttendanceRules, d: NoticeDraft): string {
  const on = `on ${dayText(d.day)}`;
  const reason = d.reason.trim().replace(/\s+/g, " ");
  const text = {
    late_in: `Coming late ${on}. I will reach the office at ${clock(d.at)}.`,
    early_out: `Leaving early ${on}. I will leave the office at ${clock(d.at)}.`,
    half_day: `Half day ${on}, ${d.half} half off. I will ${d.half === "first" ? "reach" : "leave"} the office at ${clock(halfTime(r))}.`,
    // The database reads "28 and 29 Dec" since the update that added the half day rule.
    leave: r.half_day_at || d.dayTo <= d.day ? `Leave on ${daysText(d.day, d.dayTo)}.` : `Leave from ${dayText(d.day)} to ${dayText(d.dayTo)}.`,
  }[d.kind];
  return reason ? `${text} Reason: ${reason}` : text;
}

/** Why the notice can't be sent yet, or null. The database checks again when it arrives. */
export function noticeProblem(a: ChannelAttendance, d: NoticeDraft, now: number): string | null {
  const r = a.rules!;
  const today = indiaDay(now);
  if (!d.day || (d.kind === "leave" && !d.dayTo)) return "Choose the day.";
  if (d.day < today) return "Choose today or a later day. For a day that is over, contact HR.";
  if (d.kind === "leave" && d.dayTo < d.day) return "The last day is before the first day.";
  if (d.day > addDays(today, 90) || (d.kind === "leave" && d.dayTo > addDays(d.day, 30))) return "Choose up to 31 days, starting in the next 90 days.";
  if (d.kind !== "leave" && !isWorkDay(r, d.day)) return "The office is closed on that day.";
  const at = d.kind === "half_day" ? halfTime(r) : d.kind === "leave" ? null : d.at;
  if (at && d.day === today && minutesOf(india(now).slice(11, 16)) > minutesOf(at) + 15) return `${clock(at)} has passed today.`;
  if (d.day === today && a.mine?.check_in_at && (d.kind === "late_in" || d.kind === "leave" || (d.kind === "half_day" && d.half === "first"))) return "You are already marked at work today.";
  if (d.kind === "late_in" || d.kind === "early_out") {
    const same = (a.my_notices ?? []).some((n) => n.kind === d.kind && n.day === d.day);
    if (!same && shortUsed(a, d.day) >= r.short_per_month) return `You have already used all ${r.short_per_month} late or early times that month. Please contact HR.`;
  }
  return null;
}

export type AttendanceView = { text: string; tone: "good" | "warn" | "plain"; action: "in" | "out" | null };

/** What the bar in the attendance channel says now, and which button it offers. */
export function attendanceView(a: ChannelAttendance, now: number): AttendanceView {
  // Past midnight with yesterday's answer still on screen: wait for the new one.
  if (a.day !== indiaDay(now)) return { text: "Updating...", tone: "plain", action: null };
  const t = minutesOf(india(now).slice(11, 16));
  // The times in the answer are already mine for today; this says why they differ.
  const given = (a.my_notices ?? []).filter((n) => n.day === a.day && !(n.kind === "leave" || (a.mine && n.kind !== "early_out"))).map(noticeLabel);
  const why = given.length ? `${given.join(", ")}. ` : "";

  if (a.mine) {
    const { status, check_in_at, check_out_at } = a.mine;
    let text = `Today: ${a.mine.half_day ? "Half day" : STATUS_LABEL[status]}`;
    if (check_in_at && (status === "present" || status === "late")) text += ` · in ${clockAt(check_in_at)}`;
    if (why && !check_out_at) text += ` · ${given.join(", ")}`;
    if (check_out_at) text += ` · out ${clockAt(check_out_at)}`;
    const canLeave = !!check_in_at && !check_out_at && !!a.checkout_from && !!a.checkout_until && t >= minutesOf(a.checkout_from) && t <= minutesOf(a.checkout_until);
    return { text, tone: status === "present" ? "good" : status === "late" ? "warn" : "plain", action: canLeave ? "out" : null };
  }
  if (a.day_off) return { text: a.day_off === "holiday" ? "Today is a holiday. No attendance needed." : "Today is a weekly off. No attendance needed.", tone: "plain", action: null };
  if (t < minutesOf(a.checkin_from)) return { text: `${why}Check-in opens at ${clock(a.checkin_from)}`, tone: "plain", action: null };
  if (t <= minutesOf(a.present_until)) return { text: `${why}Not marked yet. Mark by ${clock(a.present_until)} to be Present.`, tone: "warn", action: "in" };
  if (t <= minutesOf(a.late_until)) return { text: `${why}Not marked yet. You'll be marked Late until ${clock(a.late_until)}.`, tone: "warn", action: "in" };
  return { text: `${why}Not marked. Check-in closed at ${clock(a.late_until)}; contact HR if you were at work.`, tone: "warn", action: null };
}
