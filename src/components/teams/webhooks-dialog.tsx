"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Plug, Send, Trash2 } from "lucide-react";
import { isDemoMode } from "@/lib/env";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { relativeTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";

type Hook = { id: string; name: string; created_at: string; last_used_at: string | null; post_count: number; revoked_at: string | null };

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

/** Incoming webhooks of a channel: other apps (e.g. Diwakar Suite) post into it. Team owners and admins only. */
export function WebhooksDialog({ open, onClose, conversationId, channelName }: { open: boolean; onClose: () => void; conversationId: string; channelName: string }) {
  const { push } = useToast();
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("Diwakar Suite");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; url: string; secret: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    const { data, error: e } = await getSupabaseBrowserClient().rpc("list_incoming_webhooks", { p_conversation_id: conversationId });
    if (e) {
      setError(/function .* does not exist|could not find the function|PGRST202/i.test(`${e.message} ${e.code}`) ? "Webhooks need the latest database update. Ask your administrator to apply it." : friendlyError(e));
      setHooks([]);
      return;
    }
    setError(null);
    setHooks(data ?? []);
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
    if (!name.trim()) return setError("Give the webhook a name.");
    setBusy(true);
    const { data, error: e } = await getSupabaseBrowserClient().rpc("create_incoming_webhook", { p_conversation_id: conversationId, p_name: name.trim() });
    setBusy(false);
    const row = data?.[0];
    if (e || !row) return setError(friendlyError(e, "Couldn't create the webhook."));
    setCreated({ id: row.webhook_id, url: `${window.location.origin}/api/hooks/${row.webhook_id}`, secret: row.secret });
    void load();
  }

  /** Posts a small sample card through the new webhook, exactly as the other app will. */
  async function sendTest() {
    if (!created) return;
    setTesting(true);
    const card = {
      type: "table",
      title: "Test post",
      subtitle: new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }),
      summary: [{ label: "Status", value: "Connected" }],
      columns: [{ header: "Check" }, { header: "Result" }],
      rows: [["Webhook address", "OK"], ["Secret", "OK"]],
      tones: { OK: "good" },
      footer: "Sent from the webhook settings",
    };
    try {
      if (isDemoMode()) {
        const { runAs } = await import("@/lib/demo/client");
        await runAs("service_role", null, (tx) => tx.query("select public.post_incoming_webhook($1, $2, '', $3::jsonb)", [created.id, created.secret, JSON.stringify(card)]));
      } else {
        const res = await fetch(created.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${created.secret}` }, body: JSON.stringify({ card }) });
        if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `Error ${res.status}`);
      }
      push({ tone: "success", title: "Test post sent", description: `Check #${channelName}.` });
      void load();
    } catch (e) {
      push({ tone: "error", title: "Test post failed", description: e instanceof Error ? e.message : undefined });
    } finally {
      setTesting(false);
    }
  }

  async function revoke(h: Hook) {
    if (!window.confirm(`Turn off "${h.name}"? The app using it won't be able to post here any more.`)) return;
    const { error: e } = await getSupabaseBrowserClient().rpc("revoke_incoming_webhook", { p_webhook_id: h.id });
    if (e) return push({ tone: "error", title: "Couldn't turn it off", description: friendlyError(e) });
    push({ tone: "success", title: `"${h.name}" turned off` });
    void load();
  }

  const active = (hooks ?? []).filter((h) => !h.revoked_at);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title={`Incoming webhooks · #${channelName}`}
      description="Let another company app post into this channel, for example the daily Team Performance from Diwakar Suite."
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="space-y-4">
        <FormError message={error} />
        {created ? (
          <div className="space-y-3 rounded-xl border border-success-600/30 bg-success-50 p-3">
            <div className="text-sm font-semibold text-success-700">Webhook created. Copy both values now: the secret is shown only once.</div>
            <CopyField label="Webhook address" value={created.url} />
            <CopyField label="Secret" value={created.secret} />
            <p className="text-xs text-ink-600">Paste them into the other app&apos;s settings. Keep the secret private: anyone with it can post here.</p>
            <Button size="sm" loading={testing} onClick={() => void sendTest()}>
              <Send className="mr-1.5 h-4 w-4" aria-hidden="true" /> Send a test post
            </Button>
          </div>
        ) : (
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="New webhook name">
                <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. Diwakar Suite" />
              </Field>
            </div>
            <Button variant="primary" loading={busy} onClick={() => void create()}>
              Create
            </Button>
          </div>
        )}
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">In use ({active.length})</div>
          {hooks === null ? (
            <div className="py-3 text-sm text-ink-500">Loading...</div>
          ) : active.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-sm text-ink-500">No webhooks yet.</div>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {active.map((h) => (
                <li key={h.id} className="flex items-center gap-3 px-3 py-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
                    <Plug className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink-900">{h.name}</div>
                    <div className="text-xs text-ink-500">
                      {h.last_used_at ? `Last posted ${relativeTime(h.last_used_at)} · ${h.post_count} ${h.post_count === 1 ? "post" : "posts"}` : `Created ${relativeTime(h.created_at)} · not used yet`}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" aria-label={`Turn off ${h.name}`} onClick={() => void revoke(h)}>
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
