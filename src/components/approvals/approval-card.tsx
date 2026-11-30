"use client";

import { useState } from "react";
import clsx from "clsx";
import { Check, CircleCheck, CircleX, FileText, IndianRupee, RotateCcw, Undo2, X } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { fullDateTime } from "@/lib/format";
import type { Person } from "@/components/providers/people-provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { AttachmentList } from "@/components/conversation/attachment-view";
import type { Attachment } from "@/components/conversation/types";
import { KIND_LABEL, STATUS_META, money, total, type Approval } from "./approvals";

const DECISION_LABEL = { pending: "Waiting", approved: "Approved", rejected: "Rejected", changes_requested: "Asked for changes" } as const;

/** An approval request / shared bill or document, as a card in the chat. */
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
  attachments: Attachment[];
  /** Re-read after my own decision (live updates also arrive, but this is immediate). */
  onChanged?: () => void;
}) {
  const { push } = useToast();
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
    const { error } = await getSupabaseBrowserClient().rpc("decide_approval", { p_request_id: a.id, p_decision: decision, p_note: text?.trim() || null });
    setBusy(false);
    if (error) return push({ tone: "error", title: "Couldn't save your decision", description: friendlyError(error) });
    setNoteFor(null);
    setNote("");
    onChanged?.();
    push({ tone: "success", title: decision === "approved" ? "Approved" : decision === "rejected" ? "Rejected" : "Changes requested" });
  }

  async function withdraw() {
    if (!window.confirm("Withdraw this request? The approvers won't be able to act on it.")) return;
    setBusy(true);
    const { error } = await getSupabaseBrowserClient().rpc("cancel_approval", { p_request_id: a.id });
    setBusy(false);
    if (error) push({ tone: "error", title: "Couldn't withdraw", description: friendlyError(error) });
    else onChanged?.();
  }

  const rows: [string, string][] = [];
  if (a.amount !== null || a.tax_amount !== null) rows.push(["Amount", `${money(a.amount ?? 0)}${a.tax_amount ? ` + GST ${money(a.tax_amount)} = ${money(sum)}` : ""}`]);
  if (a.vendor) rows.push(["Vendor", a.vendor]);
  if (a.bill_number || a.bill_date) rows.push(["Bill", [a.bill_number, a.bill_date ? new Date(a.bill_date + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null].filter(Boolean).join(" · ")]);
  if (a.category) rows.push(["Category", a.category]);
  if (a.project) rows.push(["Project / site", a.project]);
  if (a.due_at && a.status === "pending") rows.push(["Needed by", fullDateTime(a.due_at)]);

  return (
    <div className="mt-1 max-w-[480px] overflow-hidden rounded-2xl border border-line bg-white shadow-card">
      <div className={clsx("flex items-center gap-3 border-b px-3.5 py-2.5", meta.head)}>
        <span className={clsx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white", meta.icon)}>
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">
            {KIND_LABEL[a.kind]}
            {a.needs_approval ? (a.kind === "general" ? " request" : " for approval") : " shared"}
          </div>
          <div className="truncate text-sm font-semibold text-ink-900">{a.title}</div>
        </div>
        <span className={clsx("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold", canDecide ? "bg-brand-600 text-white" : meta.chip)}>{canDecide ? "Waiting for you" : meta.label}</span>
      </div>

      {rows.length ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 px-3.5 py-2.5 text-[13px]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-500">{k}</dt>
              <dd className="font-medium text-ink-900">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {a.details ? <p className="whitespace-pre-wrap px-3.5 pb-2 text-[13px] text-ink-700">{a.details}</p> : null}
      {attachments.length ? (
        <div className="px-3.5 pb-2">
          <AttachmentList attachments={attachments} />
        </div>
      ) : null}

      {a.needs_approval ? (
        <ul className="space-y-1 border-t border-line px-3.5 py-2 text-xs text-ink-600">
          {a.approvers.map((x) => (
            <li key={x.user_id} className="flex flex-wrap items-baseline gap-x-1.5">
              <span className={clsx("font-semibold", x.decision === "approved" ? "text-success-700" : x.decision === "rejected" ? "text-danger-600" : x.decision === "changes_requested" ? "text-[#2B4C9B]" : "text-ink-700")}>
                {nameOf(x.user_id)}: {DECISION_LABEL[x.decision]}
              </span>
              {x.decided_at ? <span className="text-ink-400">· {fullDateTime(x.decided_at)}</span> : null}
              {x.note ? <span className="w-full italic text-ink-600">&ldquo;{x.note}&rdquo;</span> : null}
            </li>
          ))}
          <li className="text-ink-400">
            Requested by {nameOf(a.requester_id)} · {fullDateTime(a.created_at)}
            {a.status === "cancelled" ? " · withdrawn" : ""}
          </li>
        </ul>
      ) : (
        <div className="border-t border-line px-3.5 py-2 text-xs text-ink-400">Shared by {nameOf(a.requester_id)} · {fullDateTime(a.created_at)}</div>
      )}

      {canDecide ? (
        noteFor ? (
          <div className="space-y-2 border-t border-line px-3.5 py-3">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} autoFocus placeholder={noteFor === "rejected" ? "Reason (shown to everyone in the chat)" : "What should be changed?"} aria-label="Note" />
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setNoteFor(null)} disabled={busy}>
                Back
              </Button>
              <Button size="sm" variant={noteFor === "rejected" ? "danger" : "primary"} loading={busy} onClick={() => void decide(noteFor, note)}>
                {noteFor === "rejected" ? "Reject" : "Ask for changes"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2 border-t border-line px-3.5 py-3">
            <button type="button" disabled={busy} onClick={() => void decide("approved")} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-success-600 text-sm font-semibold text-white hover:bg-success-700 disabled:opacity-60">
              <Check className="h-4 w-4" aria-hidden="true" /> Approve
            </button>
            <button type="button" disabled={busy} onClick={() => setNoteFor("rejected")} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line text-sm font-semibold text-danger-600 hover:bg-danger-50 disabled:opacity-60">
              <X className="h-4 w-4" aria-hidden="true" /> Reject
            </button>
            <button type="button" disabled={busy} onClick={() => setNoteFor("changes_requested")} className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line text-sm font-semibold text-ink-700 hover:bg-ink-100 disabled:opacity-60">
              <RotateCcw className="h-4 w-4" aria-hidden="true" /> Changes
            </button>
          </div>
        )
      ) : canWithdraw ? (
        <div className="flex justify-end border-t border-line px-3.5 py-2">
          <button type="button" disabled={busy} onClick={() => void withdraw()} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-ink-500 hover:bg-ink-100 hover:text-ink-800">
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" /> Withdraw request
          </button>
        </div>
      ) : null}
    </div>
  );
}
