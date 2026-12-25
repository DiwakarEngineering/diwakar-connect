"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { CircleCheck, Download, FileText, IndianRupee } from "lucide-react";
import type { RpcRow } from "@/lib/database.types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { readCache, writeCache } from "@/lib/session-cache";
import { fullDateTime, relativeTime } from "@/lib/format";
import { useSession } from "@/components/providers/session-provider";
import { usePeopleById } from "@/components/providers/people-provider";
import { useChannelHrefs } from "@/components/notifications/use-channel-hrefs";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/states";
import { KIND_LABEL, STATUS_META, money, total } from "@/components/approvals/approvals";

type Row = RpcRow<"list_my_approvals">;
type Scope = "waiting" | "sent" | "bills" | "all";
const TABS: { id: Scope; label: string }[] = [
  { id: "waiting", label: "Waiting for me" },
  { id: "sent", label: "Sent by me" },
  { id: "bills", label: "Bills" },
  { id: "all", label: "All history" },
];

const csvCell = (v: unknown) => {
  const t = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** Everything waiting for my approval, what I sent, bills, and history - with an Excel (CSV) export. */
export default function ApprovalsPage() {
  const { session } = useSession();
  const channelHrefs = useChannelHrefs();
  const [scope, setScope] = useState<Scope>("waiting");
  const [rows, setRows] = useState<Row[] | null>(() => readCache<Row[]>("my-approvals:waiting") ?? null);
  const [error, setError] = useState<string | null>(null);
  const [waitingCount, setWaitingCount] = useState<number | null>(null);
  const shown = useRef(scope);

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const [{ data, error: e }, waiting] = await Promise.all([
      supabase.rpc("list_my_approvals", { p_scope: scope, p_limit: 500 }),
      scope === "waiting" ? Promise.resolve(null) : supabase.rpc("list_my_approvals", { p_scope: "waiting", p_limit: 1000 }),
    ]);
    // Another tab was opened meanwhile: this answer isn't for it.
    if (shown.current !== scope) return;
    if (e) {
      setError(
        /function .* does not exist|could not find the function|PGRST202/i.test(`${e.message} ${e.code ?? ""}`)
          ? "Approvals need the latest database update. Ask your administrator to apply it."
          : friendlyError(e, "Couldn't load approvals."),
      );
      return;
    }
    setError(null);
    setRows(data ?? []);
    writeCache(`my-approvals:${scope}`, data ?? []);
    setWaitingCount(scope === "waiting" ? (data ?? []).length : (waiting?.data ?? []).length);
  }, [scope]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const supabase = getSupabaseBrowserClient();
    const channel = supabase
      .channel("my-approvals")
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_requests" }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_approvers" }, () => void load())
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [load]);

  const people = usePeopleById(useMemo(() => (rows ?? []).flatMap((r) => [r.requester_id, ...r.approver_ids]), [rows]));
  const nameOf = (id: string | null) => (id === session.userId ? "You" : (id && people.get(id)?.display_name) || "Former employee");

  function exportCsv() {
    const head = ["Created", "Type", "Title", "Requested by", "Approvers", "Status", "Amount (INR)", "GST (INR)", "Total (INR)", "Vendor", "Bill number", "Bill date", "Category", "Project / site", "Decided", "Note"];
    const lines = (rows ?? []).map((r) =>
      [
        fullDateTime(r.created_at),
        KIND_LABEL[r.kind],
        r.title,
        nameOf(r.requester_id),
        r.approver_ids.map(nameOf).join("; "),
        STATUS_META[r.status].label,
        r.amount ?? "",
        r.tax_amount ?? "",
        total(r) ?? "",
        r.vendor,
        r.bill_number,
        r.bill_date,
        r.category,
        r.project,
        r.decided_at ? fullDateTime(r.decided_at) : "",
        r.details,
      ]
        .map(csvCell)
        .join(","),
    );
    // BOM so Excel reads ₹ and Indian names correctly.
    const blob = new Blob(["﻿" + [head.join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `approvals-${scope}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-6 md:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-ink-900">Approvals</h1>
            <p className="text-sm text-ink-500">Requests, bills and documents from your chats. Start one with the + button in any chat.</p>
          </div>
          <Button onClick={exportCsv} disabled={!rows?.length}>
            <Download className="h-4 w-4" aria-hidden="true" /> Export (Excel)
          </Button>
        </div>

        <div role="tablist" aria-label="Approvals" className="mt-5 flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={scope === t.id}
              onClick={() => {
                // Seen before in this tab: show it at once while the latest loads.
                shown.current = t.id;
                setRows(readCache<Row[]>(`my-approvals:${t.id}`) ?? null);
                setScope(t.id);
              }}
              className={clsx("rounded-full px-3.5 py-1.5 text-sm font-semibold", scope === t.id ? "bg-brand-600 text-white" : "bg-ink-100 text-ink-700 hover:bg-ink-200")}
            >
              {t.label}
              {t.id === "waiting" && waitingCount ? ` · ${waitingCount}` : ""}
            </button>
          ))}
        </div>

        <div className="mt-4 overflow-hidden rounded-2xl border border-line bg-white">
          {error ? (
            <ErrorState message={error} onRetry={() => void load()} />
          ) : rows === null ? (
            <SkeletonRows rows={4} />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<CircleCheck className="h-5 w-5" aria-hidden="true" />}
              title={scope === "waiting" ? "Nothing waiting for you" : "Nothing here yet"}
              description={scope === "waiting" ? "Requests that need your approval appear here." : "Use the + button in a chat to request an approval or share a bill."}
            />
          ) : (
            <ul className="divide-y divide-line">
              {rows.map((r) => {
                const meta = STATUS_META[r.status];
                const Icon = r.kind === "bill" ? IndianRupee : r.kind === "document" ? FileText : CircleCheck;
                const sum = total(r);
                const waitingForMe = r.status === "pending" && r.my_decision === "pending";
                const href = channelHrefs.get(r.conversation_id) ?? `/chat/${r.conversation_id}`;
                return (
                  <li key={r.id}>
                    <Link href={href} className={clsx("flex items-center gap-3 px-4 py-3 hover:bg-canvas", r.status !== "pending" && scope === "all" && "opacity-80")}>
                      <span className={clsx("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white", meta.icon)}>
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-ink-900">{r.title}</span>
                        <span className="block truncate text-xs text-ink-500">
                          {nameOf(r.requester_id)} · {KIND_LABEL[r.kind]}
                          {r.vendor ? ` · ${r.vendor}` : ""}
                          {r.due_at && r.status === "pending" ? ` · needed by ${fullDateTime(r.due_at)}` : ` · ${relativeTime(r.created_at)}`}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        {sum !== null ? <span className="block text-sm font-bold tabular-nums text-ink-900">{money(sum)}</span> : null}
                        <span className={clsx("mt-0.5 inline-block rounded-full px-2 py-0.5 text-[11px] font-bold", waitingForMe ? "bg-brand-600 text-white" : meta.chip)}>
                          {waitingForMe ? "Waiting for you" : meta.label}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
