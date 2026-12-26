import "server-only";

import type { ZodSchema } from "zod";
import { ApiError, requireServiceClient, type Caller } from "@/lib/api";
import { getAppFormAllowedHosts } from "@/lib/env.server";
import { isUuid } from "@/lib/ids";
import { logger } from "@/lib/logger";
import type { FormValues } from "@/lib/app-forms";

/** What the server needs to call the other app for a form (from app_form_target, service key). */
export type FormTarget = {
  formId: string;
  conversationId: string;
  formName: string;
  endpointUrl: string;
  secret: string;
  channelName: string;
  teamName: string;
};

/** Sent with "form.submit" when an entry is corrected in Connect. */
export type FormEntryEdit = {
  editing: true;
  /** The post in the channel that is being corrected. */
  messageId: string;
  /** The answers as they were before this correction. */
  previousValues: FormValues;
  submittedBy: { id: string | null; email: string | null; name: string | null };
  submittedAt: string;
};

/**
 * An earlier entry the caller may correct (they filled it, own the team, or are an
 * administrator), checked through their own RLS-bound client.
 */
export async function loadEntryForEdit(messageId: string, formId: string, caller: Caller): Promise<FormEntryEdit> {
  const denied = new ApiError("forbidden", "This entry can't be changed any more, or you can't change it.");
  const { data, error } = await caller.supabase.rpc("get_app_form_entry", { p_message_id: messageId });
  const row = data?.[0];
  if (error || !row || row.form_id !== formId) {
    if (error && /function .* does not exist|could not find the function|PGRST202/i.test(`${error.message} ${error.code}`)) {
      throw new ApiError("not_configured", "Editing entries needs the latest database update. Ask your administrator to apply it.");
    }
    throw denied;
  }
  const admin = requireServiceClient();
  const [{ data: profile }, { data: details }, { data: message }] = await Promise.all([
    row.submitted_by ? admin.from("profiles").select("display_name").eq("id", row.submitted_by).maybeSingle() : Promise.resolve({ data: null }),
    row.submitted_by ? admin.from("profile_details").select("email").eq("user_id", row.submitted_by).maybeSingle() : Promise.resolve({ data: null }),
    admin.from("messages").select("created_at").eq("id", messageId).maybeSingle(),
  ]);
  return {
    editing: true,
    messageId,
    previousValues: (row.answers ?? {}) as FormValues,
    submittedBy: { id: row.submitted_by, email: details?.email ?? null, name: profile?.display_name ?? null },
    submittedAt: message?.created_at ?? row.updated_at,
  };
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const TIMEOUT_MS = 15_000;

/** The form, if the caller may use it (member of an open channel, form not turned off). */
export async function loadFormTarget(formId: string, caller: Caller): Promise<FormTarget> {
  const notFound = new ApiError("not_found", "This form isn't available any more.");
  if (!isUuid(formId)) throw notFound;
  const admin = requireServiceClient();
  const { data, error } = await admin.rpc("app_form_target", { p_form_id: formId, p_user_id: caller.user.id });
  if (error) {
    if (error.code === "42501") throw notFound;
    if (error.code === "22023") throw new ApiError("forbidden", error.message);
    if (/function .* does not exist|could not find the function|PGRST202/i.test(`${error.message} ${error.code}`)) {
      throw new ApiError("not_configured", "Channel forms need the latest database update. Ask your administrator to apply it.");
    }
    logger.error("forms.target_failed", { form: formId, code: error.code ?? "unknown" });
    throw new ApiError("server_error", "Couldn't open the form. Please try again.");
  }
  const row = data?.[0];
  if (!row) throw notFound;
  return {
    formId,
    conversationId: row.conversation_id,
    formName: row.form_name,
    endpointUrl: row.endpoint_url,
    secret: row.signing_secret,
    channelName: row.channel_name,
    teamName: row.team_name,
  };
}

function hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** HMAC-SHA256 of "<timestamp>.<body>" with the form's secret (Web Crypto: Node and Workers). */
export async function signFormRequest(secret: string, timestamp: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${body}`)));
}

function checkAddress(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError("not_configured", "The form's address is not valid. Ask the team owner to check it.");
  }
  if (url.protocol !== "https:") throw new ApiError("not_configured", "The form's address must use https.");
  const allowed = getAppFormAllowedHosts();
  if (allowed && !allowed.includes(url.hostname.toLowerCase())) {
    throw new ApiError("not_configured", `Forms may not use ${url.hostname}. Ask your administrator to allow it (APP_FORMS_ALLOWED_HOSTS).`);
  }
  return url;
}

/**
 * Calls the other app's form endpoint, signed, with the member's identity.
 * event "form.open": the app answers with the fields; "form.submit": it saves
 * the answers and answers with the text/card to post.
 */
export async function callFormEndpoint<T>(
  target: FormTarget,
  caller: Caller,
  event: "form.open" | "form.submit",
  values: FormValues,
  schema: ZodSchema<T>,
  /** A correction of an earlier entry: who filled it first, so the app replaces that entry. */
  entry?: FormEntryEdit,
): Promise<T> {
  const url = checkAddress(target.endpointUrl);
  const body = JSON.stringify({
    event,
    form: { id: target.formId, name: target.formName },
    channel: { conversationId: target.conversationId, name: target.channelName, team: target.teamName },
    user: { id: caller.user.id, email: caller.user.email ?? null, name: caller.displayName },
    values,
    ...(entry ? { entry } : {}),
    sentAt: new Date().toISOString(),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signFormRequest(target.secret, timestamp, body);
  const unreachable = new ApiError("upstream_error", "Couldn't reach Diwakar Suite. Please try again in a moment.");

  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "DiwakarConnect-Forms/1",
        "X-Connect-Event": event,
        "X-Connect-Form": target.formId,
        "X-Connect-Timestamp": timestamp,
        "X-Connect-Signature": `v1=${signature}`,
      },
      body,
      // Never follow a redirect to somewhere the owner didn't enter.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    logger.warn("forms.unreachable", { form: target.formId, event, error: e instanceof Error ? e.name : "unknown" });
    throw unreachable;
  }

  const text = await res.text().catch(() => "");
  // How long the other app took, to tell a slow Suite from a slow Connect.
  logger.info("forms.upstream", { form: target.formId, event, ms: Date.now() - started });
  if (text.length > MAX_RESPONSE_BYTES) {
    logger.warn("forms.response_too_large", { form: target.formId, event });
    throw new ApiError("upstream_error", "Diwakar Suite sent too much data back.");
  }
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  // A 4xx with a proper "ok: false" answer is the app refusing the answers, not a failure.
  const usable = res.ok || (res.status >= 400 && res.status < 500 && !!json && typeof json === "object" && (json as { ok?: unknown }).ok === false);
  if (!usable) {
    logger.warn("forms.bad_status", { form: target.formId, event, status: res.status });
    if (res.status === 401 || res.status === 403) {
      throw new ApiError("upstream_error", "Diwakar Suite didn't accept the request. The form's secret may not match: ask the team owner to check it.");
    }
    if (res.status >= 300 && res.status < 400) throw new ApiError("upstream_error", "The form's address redirects somewhere else. Ask the team owner to check it.");
    const message = json && typeof json === "object" ? (json as { message?: unknown; error?: { message?: unknown } }) : null;
    const said = typeof message?.message === "string" ? message.message : typeof message?.error?.message === "string" ? message.error.message : null;
    throw new ApiError("upstream_error", said ? `Diwakar Suite: ${said.slice(0, 200)}` : `Diwakar Suite answered with an error (${res.status}).`);
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    logger.warn("forms.bad_response", { form: target.formId, event, issue: first ? `${first.path.join(".")}: ${first.message}`.slice(0, 200) : "invalid" });
    throw new ApiError("upstream_error", `Diwakar Suite sent a form Connect can't read${first ? ` (${first.path.join(".") || "body"}: ${first.message})` : ""}.`);
  }
  return parsed.data;
}
