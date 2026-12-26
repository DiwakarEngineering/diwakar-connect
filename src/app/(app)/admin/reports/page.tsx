"use client";

import { useCallback, useEffect, useState } from "react";
import { Flag } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Select, Textarea } from "@/components/ui/field";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/states";
import type { RpcRow } from "@/lib/database.types";
import { friendlyError } from "@/lib/errors";
import { fullDateTime } from "@/lib/format";
import { REPORT_REASONS } from "@/lib/report-reasons";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type Report = RpcRow<"list_reports">;
const RESULT = { open: "To review", action_taken: "Action taken", dismissed: "No action needed" } as const;

/** Messages and people reported by staff (from the phone app or the website). */
export default function AdminReportsPage() {
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState<Report[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [handling, setHandling] = useState<Report | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await getSupabaseBrowserClient().rpc("list_reports", { p_open_only: !all });
    if (e) return setError(friendlyError(e, "Couldn't load the reports."));
    setError(null);
    setRows(data ?? []);
  }, [all]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-500">Review each report, remove the message if needed, and note what you did. To stop someone using Connect, suspend them under Users.</p>
        <Select aria-label="Which reports" value={all ? "all" : "open"} onChange={(e) => setAll(e.target.value === "all")} className="w-44">
          <option value="open">To review</option>
          <option value="all">All reports</option>
        </Select>
      </div>
      <div className="mt-4 overflow-hidden rounded-2xl border border-line bg-white shadow-card">
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : rows === null ? (
          <SkeletonRows rows={4} />
        ) : rows.length === 0 ? (
          <EmptyState icon={<Flag className="h-5 w-5" aria-hidden="true" />} title={all ? "No reports yet" : "Nothing to review"} />
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start gap-3 px-4 py-4">
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-semibold text-ink-900">
                    {r.reported_name ?? "Former user"} · {REPORT_REASONS[r.reason]}
                  </div>
                  <div className="text-xs text-ink-500">
                    Reported by {r.reporter_name ?? "Former user"} · {fullDateTime(r.created_at)}
                  </div>
                  {r.message_text !== null ? (
                    <blockquote className="mt-2 whitespace-pre-wrap break-words border-l-2 border-brand-200 pl-3 text-ink-800">
                      {r.message_text || "(no text)"}
                      <span className="mt-1 block text-xs text-ink-500">
                        {[r.place ? `Sent ${r.place}` : null, fullDateTime(r.message_at), r.message_files ? `${r.message_files} file${r.message_files === 1 ? "" : "s"}` : null, r.message_deleted ? "removed" : null].filter(Boolean).join(" · ")}
                      </span>
                    </blockquote>
                  ) : null}
                  {r.details ? <p className="mt-2 text-ink-700">“{r.details}”</p> : null}
                  {r.status !== "open" ? (
                    <p className="mt-2 text-xs text-ink-500">
                      {r.handled_by_name ?? "Former user"} · {fullDateTime(r.handled_at)}
                      {r.handled_note ? ` · ${r.handled_note}` : ""}
                    </p>
                  ) : null}
                </div>
                {r.status === "open" ? (
                  <Button size="sm" variant="primary" onClick={() => setHandling(r)}>
                    Handle
                  </Button>
                ) : (
                  <Badge tone={r.status === "action_taken" ? "success" : "neutral"}>{RESULT[r.status]}</Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {handling ? (
        <HandleDialog
          report={handling}
          onClose={() => setHandling(null)}
          onDone={() => {
            setHandling(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function HandleDialog({ report, onClose, onDone }: { report: Report; onClose: () => void; onDone: () => void }) {
  const canRemove = !!report.message_id && !report.message_deleted;
  const [result, setResult] = useState<"remove" | "action_taken" | "dismissed">(canRemove ? "remove" : "action_taken");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    const { error: e } = await getSupabaseBrowserClient().rpc("resolve_report", {
      p_report_id: report.id,
      p_status: result === "dismissed" ? "dismissed" : "action_taken",
      p_note: note.trim() || null,
      p_remove_message: result === "remove",
    });
    setBusy(false);
    if (e) return setError(friendlyError(e));
    onDone();
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Handle report"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <Field label="What did you do?" hint="The person who reported it is told that it was reviewed.">
          <Select value={result} onChange={(e) => setResult(e.target.value as typeof result)}>
            {canRemove ? <option value="remove">Remove the message for everyone</option> : null}
            <option value="action_taken">Took other action (spoke to them, suspended…)</option>
            <option value="dismissed">No action needed</option>
          </Select>
        </Field>
        <Field label="Note" optional hint="Only administrators see this.">
          <Textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
