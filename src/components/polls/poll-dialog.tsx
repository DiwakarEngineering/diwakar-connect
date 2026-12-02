"use client";

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Input } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { sendMessageTo } from "@/components/conversation/send-message";

/** Create a poll in a chat or channel: posted as a message (the question) with the poll linked to it. */
export function PollDialog({ open, onClose, conversationId, me, onCreated }: { open: boolean; onClose: () => void; conversationId: string; me: string; onCreated?: () => void }) {
  const { push } = useToast();
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [closesAt, setClosesAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      setQuestion("");
      setOptions(["", ""]);
      setMultiple(false);
      setAnonymous(false);
      setClosesAt("");
      setError(null);
    }, 0);
    return () => clearTimeout(t);
  }, [open]);

  async function submit() {
    setError(null);
    const opts = options.map((o) => o.trim()).filter(Boolean);
    if (!question.trim()) return setError("Write the question.");
    if (opts.length < 2) return setError("Add at least two options.");
    if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) return setError("Options must be different.");
    if (closesAt && new Date(closesAt).getTime() <= Date.now()) return setError("The closing time must be in the future.");
    setBusy(true);
    const supabase = getSupabaseBrowserClient();
    let messageId: string | null = null;
    try {
      messageId = await sendMessageTo(conversationId, me, { body: `📊 Poll: ${question.trim()}`, mentions: [], replyToId: null, files: [] });
      const { error: e } = await supabase.rpc("create_poll", {
        p_message_id: messageId,
        p_question: question.trim(),
        p_options: opts,
        p_allow_multiple: multiple,
        p_anonymous: anonymous,
        p_closes_at: closesAt ? new Date(closesAt).toISOString() : null,
      });
      if (e) throw e;
      push({ tone: "success", title: "Poll posted" });
      onCreated?.();
      onClose();
    } catch (e) {
      if (messageId) await supabase.from("messages").update({ deleted_at: new Date().toISOString() }).eq("id", messageId);
      const err = e as { message?: string; code?: string };
      setError(
        /function .* does not exist|could not find the function|PGRST202/i.test(`${err?.message ?? ""} ${err?.code ?? ""}`)
          ? "Polls need the latest database update. Ask your administrator to apply it."
          : friendlyError(err, "Couldn't post the poll."),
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
      title="Create a poll"
      description="Everyone in this conversation can vote. Results update live."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            Post poll
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormError message={error} />
        <Field label="Question">
          <Input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} placeholder="e.g. Which day suits the site visit?" autoFocus />
        </Field>
        <div className="space-y-2">
          <div className="text-sm font-medium text-ink-800">Options</div>
          {options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                value={o}
                maxLength={120}
                aria-label={`Option ${i + 1}`}
                placeholder={`Option ${i + 1}`}
                onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))}
              />
              {options.length > 2 ? (
                <button type="button" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(options.filter((_, j) => j !== i))} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-400 hover:bg-ink-100 hover:text-ink-700">
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ))}
          {options.length < 10 ? (
            <button type="button" onClick={() => setOptions([...options, ""])} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-brand-700 hover:bg-brand-50">
              <Plus className="h-4 w-4" aria-hidden="true" /> Add option
            </button>
          ) : null}
        </div>
        <div className="divide-y divide-line rounded-xl border border-line px-3">
          <Switch checked={multiple} onChange={setMultiple} label="Allow several answers" description="People can pick more than one option." />
          <Switch checked={anonymous} onChange={setAnonymous} label="Anonymous" description="Show only the totals, not who voted for what." />
        </div>
        <Field label="Closes" optional hint="Leave empty to keep it open until you close it.">
          <Input type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
