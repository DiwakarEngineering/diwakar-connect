"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Tables } from "@/lib/database.types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useCachedState } from "@/lib/session-cache";

export type ApprovalRequest = Tables<"approval_requests">;
export type ApprovalApprover = Tables<"approval_approvers">;
export type ApprovalKind = ApprovalRequest["kind"];
export type ApprovalStatus = ApprovalRequest["status"];
export type Approval = ApprovalRequest & { approvers: ApprovalApprover[] };

export const KIND_LABEL: Record<ApprovalKind, string> = {
  general: "Approval",
  bill: "Bill",
  document: "Document",
};

export const CATEGORIES = ["Material", "Diesel / fuel", "Travel", "Labour", "Services", "Equipment", "Other"];

export const STATUS_META: Record<ApprovalStatus, { label: string; chip: string; head: string; icon: string }> = {
  pending: { label: "Waiting", chip: "bg-[#FFF1D6] text-[#8A5A00]", head: "bg-brand-50 border-brand-100", icon: "bg-brand-600" },
  approved: { label: "Approved", chip: "bg-success-50 text-success-700", head: "bg-success-50 border-success-600/15", icon: "bg-success-600" },
  rejected: { label: "Rejected", chip: "bg-danger-50 text-danger-600", head: "bg-danger-50 border-danger-600/15", icon: "bg-danger-600" },
  changes_requested: { label: "Changes asked", chip: "bg-[#E7EEFF] text-[#2B4C9B]", head: "bg-[#F1F5FF] border-[#2B4C9B]/15", icon: "bg-[#2B4C9B]" },
  cancelled: { label: "Withdrawn", chip: "bg-ink-100 text-ink-600", head: "bg-canvas border-line", icon: "bg-ink-500" },
  shared: { label: "Shared", chip: "bg-ink-100 text-ink-700", head: "bg-canvas border-line", icon: "bg-ink-600" },
};

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
export const money = (n: number | null | undefined) => (n === null || n === undefined ? "" : inr.format(Number(n)));
export const total = (r: Pick<ApprovalRequest, "amount" | "tax_amount">) =>
  r.amount === null && r.tax_amount === null ? null : Number(r.amount ?? 0) + Number(r.tax_amount ?? 0);

/** Short text stored as the chat message, shown by clients that don't render the card (and in previews). */
export function summaryText(kind: ApprovalKind, title: string, amount: number | null, needsApproval: boolean) {
  const what = kind === "bill" ? (needsApproval ? "Bill for approval" : "Bill") : kind === "document" ? (needsApproval ? "Document for sign-off" : "Document") : "Approval request";
  return `${what}: ${title}${amount !== null ? ` · ${inr.format(amount)}` : ""}`;
}

const NONE: Approval[] = [];

/** The approval requests of one conversation, live (cards in the chat). */
export function useConversationApprovals(conversationId: string) {
  const [items, setItems] = useCachedState<Approval[]>(`approvals:${conversationId}`, NONE);
  const [available, setAvailable] = useState(true);

  const load = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase
      .from("approval_requests")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) {
      // Before the approvals database update is applied the table doesn't exist.
      if (/approval_requests|does not exist|schema cache/i.test(error.message)) setAvailable(false);
      return;
    }
    const ids = (data ?? []).map((r) => r.id);
    const { data: approvers } = ids.length
      ? await supabase.from("approval_approvers").select("*").in("request_id", ids)
      : { data: [] as ApprovalApprover[] };
    const byReq = new Map<string, ApprovalApprover[]>();
    for (const a of approvers ?? []) byReq.set(a.request_id, [...(byReq.get(a.request_id) ?? []), a]);
    setItems((data ?? []).map((r) => ({ ...r, approvers: byReq.get(r.id) ?? [] })));
    setAvailable(true);
  }, [conversationId, setItems]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const supabase = getSupabaseBrowserClient();
    const channel = supabase
      .channel(`approvals:${conversationId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_requests", filter: `conversation_id=eq.${conversationId}` }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_approvers" }, () => void load())
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [conversationId, load]);

  const byMessage = useMemo(() => new Map(items.filter((i) => i.message_id).map((i) => [i.message_id!, i])), [items]);
  return useMemo(() => ({ byMessage, available, reload: load }), [available, byMessage, load]);
}
