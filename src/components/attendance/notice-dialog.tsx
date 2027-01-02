"use client";

import { useState } from "react";
import clsx from "clsx";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Input, Select } from "@/components/ui/field";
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
} from "@/lib/attendance";
import { friendlyError } from "@/lib/errors";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Coming late, leaving early, half day or leave: fills in the message, which marks the register when it is posted. */
export function NoticeDialog({ open, onClose, attendance: a, onSend, onChanged }: { open: boolean; onClose: () => void; attendance: ChannelAttendance; onSend: (body: string) => Promise<unknown>; onChanged: () => Promise<void> }) {
  const rules = a.rules!;
  const [draft, setDraft] = useState<NoticeDraft>(() => {
    let day = indiaDay(Date.now());
    for (let i = 0; i < 14 && !isWorkDay(rules, day); i++) day = addDays(day, 1);
    return fitTime(rules, { kind: "late_in", day, dayTo: day, at: "", half: "first", reason: "" });
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [today] = useState(() => indiaDay(Date.now()));
  const set = (patch: Partial<NoticeDraft>) => {
    setError(null);
    setDraft((d) => fitTime(rules, { ...d, ...patch }));
  };
  // The late shift has its own hours.
  const mine = rulesOn(rules, draft.day);
  const short = draft.kind === "late_in" || draft.kind === "early_out";
  const left = Math.max(0, rules.short_per_month - shortUsed(a, draft.day || today));
  const coming = (a.my_notices ?? []).filter((n) => n.day >= today);

  async function send() {
    const problem = noticeProblem(a, draft, Date.now());
    if (problem) return setError(problem);
    setBusy("send");
    try {
      await onSend(noticeText(rules, draft));
      set({ reason: "" });
      onClose();
    } catch (e) {
      setError(friendlyError(e as Error));
    } finally {
      setBusy(null);
    }
  }
  async function cancel(n: AttendanceNotice) {
    setBusy(n.id);
    const { error: e } = await getSupabaseBrowserClient().rpc("cancel_attendance_notice", { p_notice_id: n.id });
    if (e) setError(friendlyError(e));
    else await onChanged();
    setBusy(null);
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Late, early or leave"
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" loading={busy === "send"} onClick={() => void send()}>
            Send message
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <div role="radiogroup" aria-label="What to send" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(Object.keys(NOTICE_LABEL) as NoticeKind[]).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={draft.kind === k}
              onClick={() => set({ kind: k, at: "" })}
              className={clsx("rounded-lg border px-2 py-2 text-sm font-medium", draft.kind === k ? "border-brand-600 bg-brand-50 text-brand-800" : "border-line bg-white text-ink-700 hover:border-ink-200")}
            >
              {NOTICE_LABEL[k]}
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={draft.kind === "leave" ? "First day" : "Day"}>
            <Input type="date" min={today} value={draft.day} onChange={(e) => set({ day: e.target.value, dayTo: e.target.value > draft.dayTo ? e.target.value : draft.dayTo })} />
          </Field>
          {draft.kind === "leave" ? (
            <Field label="Last day">
              <Input type="date" min={draft.day || today} value={draft.dayTo} onChange={(e) => set({ dayTo: e.target.value })} />
            </Field>
          ) : draft.kind === "half_day" ? (
            <Field label="Which half is off">
              <Select value={draft.half} onChange={(e) => set({ half: e.target.value as NoticeDraft["half"] })}>
                <option value="first">First half (come at {clock(halfTime(mine))})</option>
                <option value="second">Second half (leave at {clock(halfTime(mine))})</option>
              </Select>
            </Field>
          ) : (
            <Field label={draft.kind === "late_in" ? "I will come at" : "I will leave at"}>
              <Select value={draft.at} onChange={(e) => set({ at: e.target.value })}>
                {noticeTimes(mine, draft.kind).map((t) => (
                  <option key={t} value={t}>
                    {clock(t)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {draft.kind !== "leave" && isLateShift(rules, draft.day) ? (
          <p className="text-sm text-ink-700">
            You are on the late shift that day, {clock(mine.office_start)} to {clock(mine.office_end)}.
          </p>
        ) : null}
        <Field label="Reason" optional>
          <Input value={draft.reason} maxLength={200} onChange={(e) => set({ reason: e.target.value })} placeholder="e.g. Doctor visit" />
        </Field>
        {short ? (
          <p className={clsx("text-sm font-medium", left ? "text-ink-700" : "text-warning-700")} role="status">
            {left} of {rules.short_per_month} left in {new Date(`${draft.day || today}T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", timeZone: "UTC" })} (coming late and leaving early together)
          </p>
        ) : null}
        {draft.day ? (
          <div className="rounded-lg bg-canvas px-3 py-2 text-sm text-ink-800">
            <div className="text-xs text-ink-500">Your message</div>
            {noticeText(rules, draft)}
          </div>
        ) : null}
        {coming.length ? (
          <div>
            <h3 className="mb-1.5 text-sm font-medium text-ink-800">Already sent</h3>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {coming.map((n) => (
                <li key={n.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 text-ink-800">
                    {dayText(n.day)} · {noticeLabel(n)}
                  </span>
                  {n.can_cancel ? (
                    <Button size="sm" variant="ghost" loading={busy === n.id} aria-label={`Cancel ${NOTICE_LABEL[n.kind].toLowerCase()} on ${dayText(n.day)}`} onClick={() => void cancel(n)}>
                      Cancel
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
