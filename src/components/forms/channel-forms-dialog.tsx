"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, ClipboardList, Copy, Trash2 } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { relativeTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { openForm } from "./use-channel-forms";

type FormRow = { id: string; name: string; description: string | null; endpoint_url: string | null; created_at: string; last_used_at: string | null; submit_count: number };

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <div className="text-xs font-semibold text-ink-600">{label}</div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-lg border border-line bg-canvas px-2.5 py-2 text-xs text-ink-900">{value}</code>
        <Button
          size="sm"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        </Button>
      </div>
    </div>
  );
}

/** A channel's forms: members fill another app's form (e.g. Diwakar Suite) from the channel. Team owners and admins only. */
export function ChannelFormsDialog({ open, onClose, conversationId, channelName }: { open: boolean; onClose: () => void; conversationId: string; channelName: string }) {
  const { push } = useToast();
  const [forms, setForms] = useState<FormRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("Daily generation");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; name: string; secret: string } | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await getSupabaseBrowserClient().rpc("list_app_forms", { p_conversation_id: conversationId });
    if (e) {
      setError(/function .* does not exist|could not find the function|PGRST202/i.test(`${e.message} ${e.code}`) ? "Forms need the latest database update. Ask your administrator to apply it." : friendlyError(e));
      setForms([]);
      return;
    }
    setError(null);
    setForms(data ?? []);
  }, [conversationId]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      setCreated(null);
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [open, load]);

  async function create() {
    if (!name.trim()) return setError("Give the form a name.");
    if (!/^https:\/\/\S+$/.test(url.trim())) return setError("The form address must start with https://");
    setBusy(true);
    const { data, error: e } = await getSupabaseBrowserClient().rpc("create_app_form", {
      p_conversation_id: conversationId,
      p_name: name.trim(),
      p_description: description.trim() || null,
      p_endpoint_url: url.trim(),
    });
    setBusy(false);
    const row = data?.[0];
    if (e || !row) return setError(friendlyError(e, "Couldn't add the form."));
    setCreated({ id: row.form_id, name: name.trim(), secret: row.secret });
    setUrl("");
    setDescription("");
    await load();
  }

  /** Opens the form exactly as a member would: proves the address and the secret work. */
  async function test(f: { id: string; name: string }) {
    setTesting(f.id);
    try {
      const def = await openForm(f.id);
      push({ tone: "success", title: "The form works", description: `"${def.title}" has ${def.fields.length} ${def.fields.length === 1 ? "field" : "fields"}.` });
    } catch (e) {
      push({ tone: "error", title: "The form didn't open", description: e instanceof Error ? e.message : undefined });
    } finally {
      setTesting(null);
    }
  }

  async function revoke(f: FormRow) {
    if (!window.confirm(`Remove "${f.name}" from #${channelName}? Members won't see it any more. Entries already sent stay in the other app.`)) return;
    const { error: e } = await getSupabaseBrowserClient().rpc("revoke_app_form", { p_form_id: f.id });
    if (e) return push({ tone: "error", title: "Couldn't remove it", description: friendlyError(e) });
    push({ tone: "success", title: `"${f.name}" removed` });
    void load();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title={`Forms · #${channelName}`}
      description="Members fill another company app's form from this channel, for example the daily generation form from Diwakar Suite. The app saves the answers and Connect posts its result here."
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="space-y-4">
        <FormError message={error} />
        {created ? (
          <div className="space-y-3 rounded-xl border border-success-600/30 bg-success-50 p-3">
            <div className="text-sm font-semibold text-success-700">Form added. Copy the signing secret now: it is shown only once.</div>
            <CopyField label="Form ID" value={created.id} />
            <CopyField label="Signing secret" value={created.secret} />
            <p className="text-xs text-ink-600">
              Paste both into Diwakar Suite. Connect signs every request with this secret, so the Suite can be sure it comes from Connect and which member sent it.
            </p>
            <div className="flex gap-2">
              <Button size="sm" loading={testing === created.id} onClick={() => void test(created)}>
                Test the form
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>
                Add another
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-line p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" hint='Members see "Fill <name>".'>
                <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. Daily generation" />
              </Field>
              <Field label="Short description" optional>
                <Input value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. One entry per site per day" />
              </Field>
            </div>
            <Field label="Form address (from Diwakar Suite)">
              <Input value={url} maxLength={500} onChange={(e) => setUrl(e.target.value)} placeholder="https://suite.example.com/api/connect/forms/daily-generation" />
            </Field>
            <div className="flex justify-end">
              <Button variant="primary" loading={busy} onClick={() => void create()}>
                Add form
              </Button>
            </div>
          </div>
        )}
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">In this channel ({forms?.length ?? 0})</div>
          {forms === null ? (
            <div className="py-3 text-sm text-ink-500">Loading...</div>
          ) : forms.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-sm text-ink-500">No forms yet.</div>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {forms.map((f) => (
                <li key={f.id} className="flex items-center gap-3 px-3 py-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
                    <ClipboardList className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink-900">{f.name}</div>
                    <div className="truncate text-xs text-ink-500" title={f.endpoint_url ?? undefined}>
                      {f.last_used_at ? `Last sent ${relativeTime(f.last_used_at)} · ${f.submit_count} ${f.submit_count === 1 ? "entry" : "entries"}` : `Added ${relativeTime(f.created_at)} · not used yet`}
                      {f.endpoint_url ? ` · ${f.endpoint_url}` : ""}
                    </div>
                  </div>
                  <Button size="sm" loading={testing === f.id} onClick={() => void test(f)}>
                    Test
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Remove ${f.name}`} onClick={() => void revoke(f)}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  );
}
