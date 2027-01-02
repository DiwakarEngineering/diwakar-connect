"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { Download, X } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Input, Select } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { clock, clockAt, hours, indiaDay, NOTICE_LABEL, noticeLabel, STATUS_LABEL, type AttendanceStatus, type Half, type NoticeKind } from "@/lib/attendance";
import { friendlyError } from "@/lib/errors";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type RegisterRow = {
  user_id: string;
  display_name: string;
  department: string | null;
  day: string;
  /** Weekly off, holiday, or before attendance started here or the person joined. */
  day_off: boolean;
  status: AttendanceStatus | null;
  check_in_at: string | null;
  check_out_at: string | null;
  corrected_by_name: string | null;
  correction_note: string | null;
  /** Missing before the attendance notices database update. */
  notices?: { id: string; kind: NoticeKind; at: string | null; half: Half | null; reason: string | null }[];
  short_used?: number;
  short_per_month?: number;
  /** On the late shift by the rota. Missing before its database update. */
  late_shift?: boolean;
};
/** Who is on the late shift on which weekdays (1 = Monday). */
type Rota = { start: string; end: string; work_days: number[]; people: { user_id: string; display_name: string; days: number[] }[] };
type Tab = "register" | "shift" | "rules";
const TAB_LABEL: Record<Tab, string> = { register: "Register", shift: "Late shift", rules: "Rules" };

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEK = DAYS.map((d) => d.slice(0, 3));
const TONE = { present: "success", late: "warning", half_day: "info", leave: "info", absent: "danger" } as const;
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The attendance register, corrections and rules of a channel. Team owners (HR) and administrators only. */
export function AttendanceDialog({ open, onClose, conversationId, channelName }: { open: boolean; onClose: () => void; conversationId: string; channelName: string }) {
  const [tab, setTab] = useState<Tab | null>(null);
  const [on, setOn] = useState<boolean | null>(null);
  const [rota, setRota] = useState<Rota | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const [{ data, error: e }, shift] = await Promise.all([
      supabase.rpc("get_attendance_settings", { p_conversation_id: conversationId }),
      // Before the rota database update this function doesn't exist: no Late shift tab.
      supabase.rpc("get_attendance_rota", { p_conversation_id: conversationId }),
    ]);
    if (e) return setError(friendlyError(e));
    const enabled = !!data?.[0]?.enabled;
    setRota(shift.data as Rota | null);
    setError(null);
    setOn(enabled);
    setTab((t) => t ?? (enabled ? "register" : "rules"));
  }, [conversationId]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void check(), 0);
    return () => clearTimeout(t);
  }, [check, open]);

  return (
    <Dialog open={open} onClose={onClose} size="lg" title={`Attendance · #${channelName}`} footer={<Button onClick={onClose}>Done</Button>}>
      <FormError message={error} />
      {on ? (
        <div role="tablist" aria-label="Attendance" className="mb-4 flex gap-1 border-b border-line">
          {(["register", ...(rota ? (["shift"] as const) : []), "rules"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={clsx("-mb-px border-b-2 px-3 py-2 text-sm font-medium", tab === t ? "border-brand-600 text-brand-700" : "border-transparent text-ink-600 hover:text-ink-900")}
            >
              {TAB_LABEL[t]}
            </button>
          ))}
        </div>
      ) : null}
      {tab === "register" && on ? <Register conversationId={conversationId} channelName={channelName} rota={rota} /> : null}
      {tab === "shift" && on && rota ? <LateShift conversationId={conversationId} rota={rota} onSaved={check} /> : null}
      {tab === "rules" ? <Rules conversationId={conversationId} onSaved={() => void check()} /> : null}
      {tab === null && !error ? <div className="py-6 text-sm text-ink-500">Loading...</div> : null}
    </Dialog>
  );
}

function Register({ conversationId, channelName, rota }: { conversationId: string; channelName: string; rota: Rota | null }) {
  const { push } = useToast();
  const today = indiaDay(Date.now());
  const [day, setDay] = useState(today);
  const [loaded, setLoaded] = useState<{ day: string; rows: RegisterRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    const { data, error: e } = await getSupabaseBrowserClient().rpc("attendance_register", { p_conversation_id: conversationId, p_from: day, p_to: day });
    if (e) return setError(friendlyError(e));
    setError(null);
    setLoaded({ day, rows: (data ?? []) as RegisterRow[] });
  }, [conversationId, day]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const rows = loaded?.day === day ? loaded.rows : null;
  const [removing, setRemoving] = useState<string | null>(null);
  const count = (s: AttendanceStatus) => rows?.filter((r) => r.status === s).length ?? 0;
  const here = count("present") + count("late") + (rows?.filter((r) => r.status === "half_day" && r.check_in_at).length ?? 0);
  const expected = rows?.filter((r) => r.status || !r.day_off).length ?? 0;

  async function removeNotice(id: string) {
    setRemoving(id);
    const { error: e } = await getSupabaseBrowserClient().rpc("cancel_attendance_notice", { p_notice_id: id });
    setRemoving(null);
    if (e) return setError(friendlyError(e));
    await load();
  }

  async function exportMonth() {
    setExporting(true);
    try {
      const month = day.slice(0, 7);
      const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
      const { data, error: e } = await getSupabaseBrowserClient().rpc("attendance_register", { p_conversation_id: conversationId, p_from: `${month}-01`, p_to: last });
      if (e) throw new Error(friendlyError(e));
      const [{ buildXlsx }, { downloadBlob }] = await Promise.all([import("@/lib/xlsx"), import("@/lib/table-snapshot")]);
      const file = buildXlsx(monthTable((data ?? []) as RegisterRow[], month, channelName));
      downloadBlob(new Blob([file as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `attendance-${month}.xlsx`);
    } catch (e) {
      push({ tone: "error", title: "Couldn't make the Excel file", description: e instanceof Error ? e.message : undefined });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Day" className="w-44">
          <Input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        </Field>
        <div className="flex-1" />
        <Button loading={exporting} onClick={() => void exportMonth()}>
          <Download className="h-4 w-4" aria-hidden="true" /> <span className="ml-1.5">Month in Excel</span>
        </Button>
      </div>
      <FormError message={error} />
      {rows ? (
        <p className="text-sm text-ink-700" role="status">
          <span className="font-semibold">{longDay(day)}</span>
          {day > today ? "" : expected === 0 ? " · no attendance needed" : ` · ${here} of ${expected} at work (${Math.round((here / expected) * 100)}%)`}
          {` · Present ${count("present")} ${count("late") ? ` · Late ${count("late")}` : ""} · Half day ${count("half_day")} · Leave ${count("leave")} · Absent ${count("absent")} · Not marked ${rows.filter((r) => !r.status && !r.day_off).length}`}
        </p>
      ) : null}
      {rows === null ? (
        error ? null : <div className="py-6 text-sm text-ink-500">Loading...</div>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {rows.map((r) => (
            <li key={r.user_id} className="px-3 py-2.5">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-ink-900">{r.display_name}</div>
                  <div className="truncate text-xs text-ink-500">
                    {[
                      r.department,
                      r.check_in_at ? `In ${clockAt(r.check_in_at)}` : null,
                      r.check_out_at ? `Out ${clockAt(r.check_out_at)}` : null,
                      r.check_in_at && r.check_out_at ? hours(Math.round((Date.parse(r.check_out_at) - Date.parse(r.check_in_at)) / 60_000)) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {rota && r.late_shift ? (
                    <div className="text-xs font-medium text-ink-700">
                      Late shift · {clock(rota.start)} to {clock(rota.end)}
                    </div>
                  ) : null}
                  {r.notices?.map((n) => {
                    const short = n.kind === "late_in" || n.kind === "early_out";
                    return (
                      <div key={n.id} className="text-xs text-ink-700">
                        <span className="font-medium">{noticeLabel(n)}</span>
                        {n.reason ? ` · ${n.reason}` : ""}
                        {short ? ` · ${r.short_used} of ${r.short_per_month} used this month` : ""}
                        {short ? (
                          <button type="button" disabled={removing === n.id} aria-label={`Remove ${NOTICE_LABEL[n.kind].toLowerCase()} of ${r.display_name}`} onClick={() => void removeNotice(n.id)} className="ml-2 font-medium text-brand-700 hover:underline disabled:opacity-50">
                            Remove
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                  {r.correction_note ? (
                    <div className="text-xs text-ink-500">
                      Corrected{r.corrected_by_name ? ` by ${r.corrected_by_name}` : ""}: {r.correction_note}
                    </div>
                  ) : null}
                </div>
                <Badge tone={r.status ? TONE[r.status] : "neutral"}>{r.status ? STATUS_LABEL[r.status] : day > today ? "To come" : r.day_off ? "Not needed" : "Not marked"}</Badge>
                {day <= today ? (
                  <Button size="sm" variant="ghost" aria-label={`Correct ${r.display_name}`} onClick={() => setFixing(fixing === r.user_id ? null : r.user_id)}>
                    Correct
                  </Button>
                ) : null}
              </div>
              {fixing === r.user_id ? (
                <Correction
                  key={`${r.user_id}-${day}`}
                  conversationId={conversationId}
                  row={r}
                  onCancel={() => setFixing(null)}
                  onSaved={() => {
                    setFixing(null);
                    void load();
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Correction({ conversationId, row, onCancel, onSaved }: { conversationId: string; row: RegisterRow; onCancel: () => void; onSaved: () => void }) {
  const [status, setStatus] = useState<AttendanceStatus>(row.status ?? "present");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (!note.trim()) return setError("Write the reason for the correction.");
    setBusy(true);
    const { error: e } = await getSupabaseBrowserClient().rpc("correct_attendance", { p_conversation_id: conversationId, p_user_id: row.user_id, p_day: row.day, p_status: status, p_note: note.trim() });
    setBusy(false);
    if (e) return setError(friendlyError(e));
    onSaved();
  }
  return (
    <div className="mt-2 space-y-2 rounded-lg bg-canvas p-3">
      <FormError message={error} />
      <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
        <Field label="Change to">
          <Select value={status} onChange={(e) => setStatus(e.target.value as AttendanceStatus)}>
            {(Object.keys(STATUS_LABEL) as AttendanceStatus[]).filter((s) => s !== "late" || row.status === "late").map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reason" hint={`${row.display_name} is told, and the change is logged.`}>
          <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Was at the Bhojusar site" />
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" loading={busy} onClick={() => void save()}>
          Save correction
        </Button>
      </div>
    </div>
  );
}

/** The late hours rota: who is on it on each weekday. Everyone else has the office hours. */
function LateShift({ conversationId, rota, onSaved }: { conversationId: string; rota: Rota; onSaved: () => Promise<void> }) {
  const { push } = useToast();
  const [start, setStart] = useState(rota.start);
  const [end, setEnd] = useState(rota.end);
  const [days, setDays] = useState(() => new Map(rota.people.map((p) => [p.user_id, p.days])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const on = (d: number) => rota.people.filter((p) => days.get(p.user_id)?.includes(d));
  const shown = WEEK.map((_, i) => i + 1).filter((d) => rota.work_days.includes(d) || on(d).length);
  const duties = rota.people.filter((p) => days.get(p.user_id)?.length);
  const change = (id: string, d: number, add: boolean) =>
    setDays((m) => new Map(m).set(id, add ? [...(m.get(id) ?? []), d].sort() : (m.get(id) ?? []).filter((x) => x !== d)));

  async function save() {
    setBusy(true);
    const { error: e } = await getSupabaseBrowserClient().rpc("save_attendance_rota", {
      p_conversation_id: conversationId,
      p_start: start,
      p_end: end,
      p_people: Object.fromEntries(duties.map((p) => [p.user_id, days.get(p.user_id)!])),
    });
    setBusy(false);
    if (e) return setError(friendlyError(e));
    setError(null);
    push({ tone: "success", title: "Late shift saved", description: "Everyone whose days changed is told." });
    await onSaved();
  }

  return (
    <div className="space-y-4">
      <FormError message={error} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Late shift from">
          <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Until">
          <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
      </div>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {shown.map((d) => (
          <li key={d} aria-label={DAYS[d - 1]} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
            <span className="w-24 text-sm font-medium text-ink-800">{DAYS[d - 1]}</span>
            {on(d).map((p) => (
              <span key={p.user_id} className="inline-flex items-center gap-1 rounded-full bg-brand-50 py-1 pl-3 pr-1.5 text-xs font-medium text-brand-800">
                {p.display_name}
                <button type="button" aria-label={`Take ${p.display_name} off ${DAYS[d - 1]}`} onClick={() => change(p.user_id, d, false)} className="rounded-full p-0.5 hover:bg-brand-100">
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            ))}
            <select
              aria-label={`Add to ${DAYS[d - 1]}`}
              value=""
              onChange={(e) => e.target.value && change(e.target.value, d, true)}
              className="max-w-40 rounded-full border border-line bg-white px-2 py-1 text-xs font-medium text-ink-700 hover:border-ink-200 focus:border-brand-600"
            >
              <option value="">Add person</option>
              {rota.people
                .filter((p) => !days.get(p.user_id)?.includes(d))
                .map((p) => (
                  <option key={p.user_id} value={p.user_id}>
                    {p.display_name}
                  </option>
                ))}
            </select>
          </li>
        ))}
      </ul>
      {duties.length ? <p className="text-xs text-ink-500">Duties per week: {duties.map((p) => `${p.display_name} ${days.get(p.user_id)!.length}`).join(" · ")}</p> : null}
      <div className="flex justify-end">
        <Button variant="primary" loading={busy} onClick={() => void save()}>
          Save late shift
        </Button>
      </div>
    </div>
  );
}

type RulesForm = { enabled: boolean; days: number[]; holidays: string[]; officeFrom: string; officeUntil: string; short: number; times: number; halfAt: string };
const PROPOSED: RulesForm = { enabled: true, days: [1, 2, 3, 4, 5, 6], holidays: [], officeFrom: "10:00", officeUntil: "19:00", short: 120, times: 4, halfAt: "14:00" };
// Check-in and check-out times aren't used any more, but the database function still asks for them.
const UNUSED = { p_checkin_from: "09:00", p_present_until: "11:00", p_late_until: "11:00", p_checkout_enabled: false, p_checkout_from: "17:30", p_checkout_until: "20:00" };

function Rules({ conversationId, onSaved }: { conversationId: string; onSaved: () => void }) {
  const { push } = useToast();
  const { isAdmin } = useSession();
  const [form, setForm] = useState<RulesForm | null>(null);
  const [wasOn, setWasOn] = useState(false);
  // The database has the notices update: its rules can be shown and saved.
  const [withNotices, setWithNotices] = useState(true);
  const [withHalfAt, setWithHalfAt] = useState(true);
  const [holiday, setHoliday] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    void getSupabaseBrowserClient()
      .rpc("get_attendance_settings", { p_conversation_id: conversationId })
      .then(({ data, error: e }) => {
        if (gone) return;
        if (e) return setError(friendlyError(e));
        const s = data?.[0];
        setWasOn(!!s?.enabled);
        setWithNotices(!s || s.office_start !== undefined);
        setWithHalfAt(!s || s.half_day_at !== undefined);
        const hm = (t: string) => t.slice(0, 5);
        setForm(
          s
            ? { enabled: s.enabled, days: s.work_days, holidays: s.holidays, officeFrom: hm(s.office_start ?? PROPOSED.officeFrom), officeUntil: hm(s.office_end ?? PROPOSED.officeUntil), short: s.short_minutes ?? PROPOSED.short, times: s.short_per_month ?? PROPOSED.times, halfAt: hm(s.half_day_at ?? PROPOSED.halfAt) }
            : PROPOSED,
        );
      });
    return () => {
      gone = true;
    };
  }, [conversationId]);

  const set = (patch: Partial<RulesForm>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const holidays = useMemo(() => [...(form?.holidays ?? [])].sort(), [form?.holidays]);

  if (!form) return error ? <FormError message={error} /> : <div className="py-6 text-sm text-ink-500">Loading...</div>;
  if (!wasOn && !isAdmin) return <p className="py-4 text-sm text-ink-700">Attendance is off in this channel. Ask an administrator to turn it on; after that you can change its rules here.</p>;

  async function save() {
    if (!form) return;
    setBusy(true);
    const { error: e } = await getSupabaseBrowserClient().rpc("save_attendance_settings", {
      p_conversation_id: conversationId,
      p_enabled: form.enabled,
      ...UNUSED,
      p_work_days: form.days,
      p_holidays: holidays,
      ...(withNotices ? { p_office_start: form.officeFrom, p_office_end: form.officeUntil, p_short_minutes: form.short, p_short_per_month: form.times } : {}),
      ...(withHalfAt ? { p_half_day_at: form.halfAt } : {}),
    });
    setBusy(false);
    if (e) return setError(friendlyError(e));
    setError(null);
    setWasOn(form.enabled);
    push({ tone: "success", title: form.enabled ? "Attendance rules saved" : "Attendance is off in this channel" });
    onSaved();
  }
  const time = (label: string, key: "officeFrom" | "officeUntil" | "halfAt") => (
    <Field label={label}>
      <Input type="time" value={form[key]} onChange={(e) => set({ [key]: e.target.value })} />
    </Field>
  );

  return (
    <div className="space-y-4">
      <FormError message={error} />
      <Switch checked={form.enabled} onChange={(enabled) => set({ enabled })} label="Attendance is marked in this channel" />
      {withNotices ? (
        <div>
          <div className="grid gap-3 sm:grid-cols-3">
            {time("Office opens", "officeFrom")}
            {time("Office closes", "officeUntil")}
            {withHalfAt ? time("Half day changes at", "halfAt") : null}
            <Field label="Late or early by up to">
              <Select value={String(form.short)} onChange={(e) => set({ short: Number(e.target.value) })}>
                {Array.from(new Set([30, 60, 90, 120, 150, 180, 240, form.short]))
                  .sort((a, b) => a - b)
                  .map((m) => (
                    <option key={m} value={m}>
                      {m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Times a month">
              <Input type="number" min={0} max={31} value={form.times} onChange={(e) => set({ times: Math.min(31, Math.max(0, Math.round(Number(e.target.value)))) })} />
            </Field>
          </div>
          <p className="mt-1.5 text-xs text-ink-500">Coming late and leaving early are counted together.</p>
        </div>
      ) : null}
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-ink-800">Working days</legend>
        <div className="flex flex-wrap gap-2">
          {WEEK.map((name, i) => {
            const d = i + 1;
            const checked = form.days.includes(d);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={checked}
                onClick={() => set({ days: checked ? form.days.filter((x) => x !== d) : [...form.days, d].sort() })}
                className={clsx("rounded-full border px-3 py-1 text-sm font-medium", checked ? "border-brand-600 bg-brand-50 text-brand-800" : "border-line bg-white text-ink-500")}
              >
                {name}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div>
        <div className="flex items-end gap-2">
          <Field label="Holidays" className="w-44">
            <Input type="date" value={holiday} onChange={(e) => setHoliday(e.target.value)} />
          </Field>
          <Button
            disabled={!holiday}
            onClick={() => {
              set({ holidays: Array.from(new Set([...form.holidays, holiday])) });
              setHoliday("");
            }}
          >
            Add holiday
          </Button>
        </div>
        {holidays.length ? (
          <ul className="mt-2 flex flex-wrap gap-2">
            {holidays.map((h) => (
              <li key={h} className="inline-flex items-center gap-1 rounded-full bg-ink-100 py-1 pl-3 pr-1.5 text-xs font-medium text-ink-700">
                {longDay(h)}
                <button type="button" aria-label={`Remove ${longDay(h)}`} onClick={() => set({ holidays: form.holidays.filter((x) => x !== h) })} className="rounded-full p-0.5 hover:bg-ink-200">
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="flex justify-end">
        <Button variant="primary" loading={busy} onClick={() => void save()}>
          Save rules
        </Button>
      </div>
    </div>
  );
}

const SHORT = { present: "P", late: "L", half_day: "HD", leave: "LV", absent: "A" } as const;

/** One row per person, one column per day, then the totals. */
function monthTable(rows: RegisterRow[], month: string, channelName: string) {
  const days = Array.from(new Set(rows.map((r) => r.day))).sort();
  const people = new Map<string, RegisterRow[]>();
  for (const r of rows) people.set(r.user_id, [...(people.get(r.user_id) ?? []), r]);
  // Days from before Late was dropped.
  const late = rows.some((r) => r.status === "late");
  const title = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  return {
    sheetName: `Attendance ${month}`,
    title: `Attendance · ${title}`,
    subtitle: `#${channelName}`,
    columns: [
      { header: "Name" },
      { header: "Department" },
      ...days.map((d) => ({ header: String(Number(d.slice(8))), align: "center" as const })),
      ...["Present", ...(late ? ["Late"] : []), "Half day", "Leave", "Absent", "Not marked", "Came late or left early"].map((header) => ({ header, align: "right" as const })),
    ],
    rows: Array.from(people.values()).map((list) => {
      const byDay = new Map(list.map((r) => [r.day, r]));
      const total = (s: AttendanceStatus) => String(list.filter((r) => r.status === s).length);
      return [
        list[0]!.display_name,
        list[0]!.department ?? "",
        ...days.map((d) => {
          const r = byDay.get(d);
          const status = r?.status ? SHORT[r.status] : r?.day_off ? "–" : "";
          // With notice: "P*". The notices themselves are in the register.
          return r?.notices?.some((n) => n.kind === "late_in" || n.kind === "early_out") ? `${status}*` : status;
        }),
        total("present"),
        ...(late ? [total("late")] : []),
        total("half_day"),
        total("leave"),
        total("absent"),
        String(list.filter((r) => !r.status && !r.day_off).length),
        String(list[0]!.short_used ?? 0),
      ];
    }),
    tones: { L: "warn" as const, A: "bad" as const, P: "good" as const, "P*": "good" as const, "L*": "warn" as const },
    footer: `P present${late ? " · L late" : ""} · HD half day · LV leave · A absent · * came late or left early with a message · – not needed (day off, still to come, or before attendance started) · empty: not marked. Times and corrections are in Diwakar Connect.`,
  };
}
