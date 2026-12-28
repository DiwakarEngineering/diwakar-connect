"use client";

import { useCallback, useEffect, useMemo } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { FormCache } from "@/lib/form-cache";
import { onSessionCacheCleared, useCachedState } from "@/lib/session-cache";
import type { FormDefinition, FormValues } from "@/lib/app-forms";

export type ChannelForm = { id: string; name: string; description: string | null };

const NO_FORMS: ChannelForm[] = [];

/** The forms a channel offers (e.g. "Daily generation" from Diwakar Suite). Empty outside channels. */
export function useChannelForms(conversationId: string, isChannel: boolean) {
  const [forms, setForms] = useCachedState<ChannelForm[]>(`forms:${conversationId}`, NO_FORMS);

  const reload = useCallback(async () => {
    if (!isChannel) return;
    const { data, error } = await getSupabaseBrowserClient().rpc("list_app_forms", { p_conversation_id: conversationId });
    // Before the forms database update is applied the function doesn't exist: no forms.
    if (error) return setForms(NO_FORMS);
    setForms((data ?? []).map((f) => ({ id: f.id, name: f.name, description: f.description })));
  }, [conversationId, isChannel, setForms]);

  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);

  // Fetch the forms once the channel has settled, so the button opens them at once.
  useEffect(() => {
    if (!forms.length) return;
    const t = setTimeout(() => forms.slice(0, 3).forEach((f) => formCache.ahead(f.id)), 250);
    return () => clearTimeout(t);
  }, [forms]);

  return { forms, reload };
}

/** A post that is a form entry the viewer may correct (they filled it, own the team, or are an admin). */
export type FormEntryRef = { messageId: string; formId: string; editCount: number };

const NO_ENTRIES = new Map<string, FormEntryRef>();

/**
 * The editable form entries in a channel, by post. Reloads when refreshKey changes
 * (e.g. when cards arrive or change), so a new entry gets its Edit button.
 */
export function useFormEntries(conversationId: string, isChannel: boolean, refreshKey: unknown) {
  const [entries, setEntries] = useCachedState<Map<string, FormEntryRef>>(`form-entries:${conversationId}`, NO_ENTRIES);
  const reload = useCallback(async () => {
    if (!isChannel) return;
    const { data, error } = await getSupabaseBrowserClient().rpc("list_app_form_entries", { p_conversation_id: conversationId });
    // Before the database update is applied the function doesn't exist: nothing to edit.
    if (error) return setEntries(NO_ENTRIES);
    setEntries(new Map((data ?? []).map((e) => [e.message_id, { messageId: e.message_id, formId: e.form_id, editCount: e.edit_count }])));
  }, [conversationId, isChannel, setEntries]);
  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload, refreshKey]);
  return useMemo(() => ({ entries, reload }), [entries, reload]);
}

/** The answers of an entry, to correct them. */
export async function getFormEntry(messageId: string): Promise<{ formId: string; values: FormValues }> {
  const { data, error } = await getSupabaseBrowserClient().rpc("get_app_form_entry", { p_message_id: messageId });
  const row = data?.[0];
  if (error || !row) throw new FormApiError("This entry can't be changed any more, or you can't change it.");
  return { formId: row.form_id, values: (row.answers ?? {}) as FormValues };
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

async function post<T>(path: string, values: FormValues, editMessageId?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values, editMessageId }), credentials: "same-origin" });
  } catch {
    throw new FormApiError("Can't reach the server. Check your connection and try again.");
  }
  const json = (await res.json().catch(() => null)) as (T & ApiFailure) | null;
  if (res.status === 422 && json) throw new FormApiError(json.message ?? "Please check the highlighted answers.", json.errors ?? {});
  if (!res.ok || !json) throw new FormApiError(json?.error?.message ?? `Request failed (${res.status}).`);
  return json;
}

export const openForm = (formId: string, values: FormValues = {}) => post<{ form: FormDefinition }>(`/api/forms/${formId}/open`, values).then((r) => r.form);
/** Forms already fetched in this tab, so they open at once. */
export const formCache = new FormCache<FormDefinition>((formId, values) => openForm(formId, values as FormValues));
onSessionCacheCleared(() => formCache.clear());

/** Sends the answers; with editMessageId they correct that earlier entry (its post is updated in place). */
export const submitForm = (formId: string, values: FormValues, editMessageId?: string) =>
  post<{ ok: true; messageId: string; edited?: boolean; message: string | null }>(`/api/forms/${formId}/submit`, values, editMessageId);
