"use client";

import { useCallback, useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { FormDefinition, FormValues } from "@/lib/app-forms";

export type ChannelForm = { id: string; name: string; description: string | null };

/** The forms a channel offers (e.g. "Daily generation" from Diwakar Suite). Empty outside channels. */
export function useChannelForms(conversationId: string, isChannel: boolean) {
  const [forms, setForms] = useState<ChannelForm[]>([]);

  const reload = useCallback(async () => {
    if (!isChannel) return;
    const { data, error } = await getSupabaseBrowserClient().rpc("list_app_forms", { p_conversation_id: conversationId });
    // Before the forms database update is applied the function doesn't exist: no forms.
    if (error) return setForms([]);
    setForms((data ?? []).map((f) => ({ id: f.id, name: f.name, description: f.description })));
  }, [conversationId, isChannel]);

  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);

  return { forms, reload };
}

type ApiFailure = { error?: { code?: string; message?: string }; ok?: false; message?: string; errors?: Record<string, string> };

export class FormApiError extends Error {
  constructor(
    message: string,
    public fieldErrors: Record<string, string> = {},
  ) {
    super(message);
  }
}

async function post<T>(path: string, values: FormValues): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }), credentials: "same-origin" });
  } catch {
    throw new FormApiError("Can't reach the server. Check your connection and try again.");
  }
  const json = (await res.json().catch(() => null)) as (T & ApiFailure) | null;
  if (res.status === 422 && json) throw new FormApiError(json.message ?? "Please check the highlighted answers.", json.errors ?? {});
  if (!res.ok || !json) throw new FormApiError(json?.error?.message ?? `Request failed (${res.status}).`);
  return json;
}

export const openForm = (formId: string, values: FormValues = {}) => post<{ form: FormDefinition }>(`/api/forms/${formId}/open`, values).then((r) => r.form);
export const submitForm = (formId: string, values: FormValues) => post<{ ok: true; messageId: string; message: string | null }>(`/api/forms/${formId}/submit`, values);
