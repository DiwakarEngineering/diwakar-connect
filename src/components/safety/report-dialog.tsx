"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Select, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { friendlyError } from "@/lib/errors";
import { REPORT_REASONS, type ReportReason } from "@/lib/report-reasons";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Report a message to the administrators. */
export function ReportDialog({ messageId, onClose }: { messageId: string; onClose: () => void }) {
  const { push } = useToast();
  const [reason, setReason] = useState<ReportReason>("harassment");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send() {
    setBusy(true);
    const { error: e } = await getSupabaseBrowserClient().rpc("report_content", { p_reason: reason, p_message_id: messageId, p_user_id: null, p_details: details.trim() || null });
    setBusy(false);
    if (e) return setError(friendlyError(e));
    push({ tone: "success", title: "Report sent", description: "An administrator will review it. The person isn't told who reported them." });
    onClose();
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="Report message"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void send()}>
            Send report
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <Field label="Reason">
          <Select value={reason} onChange={(e) => setReason(e.target.value as ReportReason)}>
            {Object.entries(REPORT_REASONS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Details" optional>
          <Textarea rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
