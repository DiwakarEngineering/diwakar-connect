"use client";

import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Check, Paperclip, X } from "lucide-react";
import { ALLOWED_ATTACHMENT_TYPES, MAX_FILES_PER_MESSAGE } from "@/lib/constants";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { fileSize } from "@/lib/format";
import type { Person } from "@/components/providers/people-provider";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Input, Select, Textarea } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { sendMessageTo } from "@/components/conversation/send-message";
import { CATEGORIES, summaryText, type ApprovalKind } from "./approvals";

const ALLOWED = new Set<string>(ALLOWED_ATTACHMENT_TYPES);
const KINDS: { id: ApprovalKind; label: string }[] = [
  { id: "general", label: "General" },
  { id: "bill", label: "Bill / expense" },
  { id: "document", label: "Document sign-off" },
];

const num = (v: string) => {
  const t = v.replace(/[,\s₹]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
};

/**
 * Request approval / share a bill or document in a chat. The request is posted as a
 * message (summary + files) and linked to an approval record; the people picked approve.
 */
export function ApprovalDialog({
  open,
  onClose,
  conversationId,
  me,
  members,
  initialKind,
  maxAttachmentMb,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  conversationId: string;
  me: string;
  /** People in this chat other than me (approver choices). */
  members: Person[];
  initialKind: ApprovalKind;
  maxAttachmentMb: number;
  onCreated?: () => void;
}) {
  const { push } = useToast();
  const [kind, setKind] = useState<ApprovalKind>(initialKind);
  const [needsApproval, setNeedsApproval] = useState(true);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [amount, setAmount] = useState("");
  const [tax, setTax] = useState("");
  const [vendor, setVendor] = useState("");
  const [billNumber, setBillNumber] = useState("");
  const [billDate, setBillDate] = useState("");
  const [category, setCategory] = useState("");
  const [project, setProject] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [approvers, setApprovers] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Fresh form each time it opens; in a 1:1 chat the other person is the approver.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      setKind(initialKind);
      setNeedsApproval(initialKind === "general");
      setTitle("");
      setDetails("");
      setAmount("");
      setTax("");
      setVendor("");
      setBillNumber("");
      setBillDate("");
      setCategory("");
      setProject("");
      setDueAt("");
      setApprovers(members.length === 1 ? [members[0]!.id] : []);
      setFiles([]);
      setError(null);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when it opens
  }, [open]);

  const approvalOn = kind === "general" || needsApproval;

  function addFiles(list: FileList) {
    const next = [...files];
    for (const f of Array.from(list)) {
      if (!ALLOWED.has(f.type)) {
        push({ tone: "error", title: `"${f.name}" can't be attached`, description: "Use PDF, Office documents, images or text files." });
        continue;
      }
      if (f.size > maxAttachmentMb * 1024 * 1024) {
        push({ tone: "error", title: `"${f.name}" is too large`, description: `The limit is ${maxAttachmentMb} MB.` });
        continue;
      }
      if (next.length < MAX_FILES_PER_MESSAGE) next.push(f);
    }
    setFiles(next);
  }

  async function submit() {
    setError(null);
    const a = num(amount);
    const g = num(tax);
    if (!title.trim()) return setError("Add a short title.");
    if (Number.isNaN(a) || Number.isNaN(g)) return setError("Amounts must be numbers, e.g. 48500 or 48,500.50.");
    if (approvalOn && approvers.length === 0) return setError("Choose who should approve.");
    if (kind === "document" && files.length === 0) return setError("Attach the document.");
    setBusy(true);
    const supabase = getSupabaseBrowserClient();
    let messageId: string | null = null;
    try {
      const body = summaryText(kind, title.trim(), a === null && g === null ? null : (a ?? 0) + (g ?? 0), approvalOn);
      messageId = await sendMessageTo(conversationId, me, { body, mentions: [], replyToId: null, files });
      const { error: e } = await supabase.rpc("create_approval_request", {
        p_message_id: messageId,
        p_kind: kind,
        p_title: title.trim(),
        p_approver_ids: approvalOn ? approvers : [],
        p_details: details.trim() || null,
        p_amount: kind === "document" ? null : a,
        p_tax_amount: kind === "bill" ? g : null,
        p_vendor: kind === "bill" ? vendor.trim() || null : null,
        p_bill_number: kind === "bill" ? billNumber.trim() || null : null,
        p_bill_date: kind === "bill" && billDate ? billDate : null,
        p_project: project.trim() || null,
        p_category: kind === "bill" ? category || null : null,
        p_due_at: approvalOn && dueAt ? new Date(dueAt).toISOString() : null,
      });
      if (e) throw e;
      push({ tone: "success", title: approvalOn ? "Sent for approval" : kind === "bill" ? "Bill shared" : "Document shared" });
      onCreated?.();
      onClose();
    } catch (e) {
      // Don't leave a half-made request behind.
      if (messageId) await supabase.from("messages").update({ deleted_at: new Date().toISOString() }).eq("id", messageId);
      const err = e as { message?: string; code?: string };
      setError(
        /function .* does not exist|could not find the function|PGRST202/i.test(`${err?.message ?? ""} ${err?.code ?? ""}`)
          ? "Approvals need the latest database update. Ask your administrator to apply it."
          : friendlyError(err, "Couldn't send the request."),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      size="lg"
      title={kind === "general" ? "Request approval" : kind === "bill" ? "Share a bill" : "Share a document"}
      description={approvalOn ? "The people you choose are asked to approve. Everyone chosen must approve." : "Shared in this chat for everyone to see."}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            {approvalOn ? "Send for approval" : "Share"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <div role="radiogroup" aria-label="Type" className="flex rounded-xl bg-ink-100 p-1">
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              role="radio"
              aria-checked={kind === k.id}
              onClick={() => {
                setKind(k.id);
                setNeedsApproval(k.id === "general" ? true : needsApproval);
              }}
              className={clsx("flex-1 rounded-lg px-2 py-1.5 text-sm font-semibold", kind === k.id ? "bg-white text-ink-900 shadow-card" : "text-ink-500 hover:text-ink-800")}
            >
              {k.label}
            </button>
          ))}
        </div>

        <Field label="Title">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder={kind === "bill" ? "e.g. Cement purchase - Bhojusar site" : kind === "document" ? "e.g. Inverter warranty agreement" : "e.g. Leave on 4-5 December"} />
        </Field>

        {kind !== "document" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Amount (₹)" optional={kind === "general"}>
              <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" />
            </Field>
            {kind === "bill" ? (
              <Field label="GST (₹)" optional>
                <Input value={tax} onChange={(e) => setTax(e.target.value)} inputMode="decimal" placeholder="0.00" />
              </Field>
            ) : (
              <Field label="Project / site" optional>
                <Input value={project} onChange={(e) => setProject(e.target.value)} maxLength={120} />
              </Field>
            )}
          </div>
        ) : null}

        {kind === "bill" ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Vendor" optional>
                <Input value={vendor} onChange={(e) => setVendor(e.target.value)} maxLength={120} />
              </Field>
              <Field label="Bill number" optional>
                <Input value={billNumber} onChange={(e) => setBillNumber(e.target.value)} maxLength={60} />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Bill date" optional>
                <Input type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
              </Field>
              <Field label="Category" optional>
                <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">Choose</option>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Project / site" optional>
                <Input value={project} onChange={(e) => setProject(e.target.value)} maxLength={120} />
              </Field>
            </div>
          </>
        ) : null}

        <div>
          <div className="mb-1.5 flex items-center justify-between text-sm font-medium text-ink-800">
            <span>{kind === "bill" ? "Bill (photo or PDF)" : kind === "document" ? "Document" : "Attachments"}</span>
            {kind !== "document" ? <span className="text-xs font-normal text-ink-400">Optional</span> : null}
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={ALLOWED_ATTACHMENT_TYPES.join(",")}
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer.files) addFiles(e.dataTransfer.files);
            }}
            className="rounded-xl border-[1.5px] border-dashed border-brand-300 bg-[#FFF9F3] p-3"
          >
            {files.length ? (
              <ul className="mb-2 space-y-1.5">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 text-sm">
                    <Paperclip className="h-3.5 w-3.5 shrink-0 text-ink-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <span className="text-xs text-ink-400">{fileSize(f.size)}</span>
                    <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="rounded p-0.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700">
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <button type="button" onClick={() => fileRef.current?.click()} className="w-full text-center text-sm font-medium text-brand-800">
              <Paperclip className="mr-1 inline h-4 w-4 align-[-3px]" aria-hidden="true" />
              {files.length ? "Add more files" : "Choose files or drop them here"}
            </button>
          </div>
        </div>

        {kind !== "general" ? (
          <div className="rounded-xl border border-line px-3">
            <Switch checked={needsApproval} onChange={setNeedsApproval} label="Needs approval" description="Ask people in this chat to approve it. Turn off to just share it." />
          </div>
        ) : null}

        {approvalOn ? (
          <>
            <div>
              <div className="mb-1.5 text-sm font-medium text-ink-800">Who should approve</div>
              {members.length === 0 ? (
                <p className="text-sm text-ink-500">There&apos;s no one else in this chat to approve it.</p>
              ) : (
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-line p-1.5">
                  {members.map((p) => {
                    const on = approvers.includes(p.id);
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          onClick={() => setApprovers(on ? approvers.filter((x) => x !== p.id) : [...approvers, p.id].slice(0, 10))}
                          className={clsx("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm", on ? "bg-brand-50" : "hover:bg-canvas")}
                        >
                          <Avatar name={p.display_name} path={p.avatar_path} userId={p.id} availability={p.availability} showPresence size="sm" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-ink-900">{p.display_name}</span>
                            {p.title ? <span className="block truncate text-xs text-ink-500">{p.title}</span> : null}
                          </span>
                          <span className={clsx("flex h-5 w-5 items-center justify-center rounded border", on ? "border-brand-600 bg-brand-600 text-white" : "border-ink-300")}>
                            {on ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <Field label="Needed by" optional>
              <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
            </Field>
          </>
        ) : null}

        <Field label="Note" optional>
          <Textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={3} maxLength={2000} placeholder="Anything the approver should know" />
        </Field>
      </div>
    </Dialog>
  );
}
