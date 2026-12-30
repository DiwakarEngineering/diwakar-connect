import "server-only";

import { requireServiceClient, type Caller } from "@/lib/api";
import { formDefinitionSchema, type FormField, type FormValues } from "@/lib/app-forms";
import { callFormEndpoint, type FormTarget } from "@/lib/app-forms.server";
import { logger } from "@/lib/logger";
import { buildSiteCard, buildSiteReport, readSiteForm, REPORT_SITES, type SiteDay } from "@/lib/site-report";
import { siteKey, type SiteKey } from "@/lib/site-reasons";
import type { Json } from "@/lib/database.types";

/** The form's fields, to know which box is which site's or inverter's. Null if the other app doesn't say. */
export async function openFields(target: FormTarget, caller: Caller, values: FormValues): Promise<FormField[] | null> {
  try {
    return (await callFormEndpoint(target, caller, "form.open", values, formDefinitionSchema)).fields;
  } catch {
    return null;
  }
}

/** Without the fields: go by the answers' own names, and the site named in what the other app said. */
function guessFields(values: FormValues, said: string): FormField[] {
  const named = REPORT_SITES.find((s) => said.toLowerCase().includes(s.name.split(" - ")[0]!.toLowerCase()))?.name;
  return Object.entries(values).map(([id, v]) => {
    const label = id.replace(/[_.-]+/g, " ");
    if (Array.isArray(v)) return { type: "timeranges", id, label };
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return { type: "date", id, label };
    if (typeof v === "number" || (typeof v === "string" && v.trim() && Number.isFinite(Number(v)))) return { type: "number", id, label };
    if (/reason|remark|note/.test(id)) return { type: "textarea", id, label };
    return { type: "select", id, label, options: typeof v === "string" ? [{ value: v, label: (/site|plant/.test(id) && !siteKey(v) && named) || v }] : [] };
  });
}

/**
 * The site's own report, to post with its entry. `fields` was asked for while the entry was being
 * saved; it is only waited for a moment longer, so sending stays quick. Null for any other form.
 */
export async function siteEntryReport(fields: Promise<FormField[] | null>, values: FormValues, said: string) {
  try {
    const known = await Promise.race([fields, new Promise<null>((r) => setTimeout(r, 5000, null))]);
    return buildSiteCard(readSiteForm(known ?? guessFields(values, said), values));
  } catch (e) {
    logger.error("site_report.card_failed", { error: String((e as Error)?.message ?? e).slice(0, 200) });
    return null;
  }
}

/** 11:30 AM in India on the day after (06:00 UTC): when a day's report is posted. The timer is in wrangler.jsonc. */
const postsAt = (date: string) => Date.parse(`${date}T06:00:00Z`) + 86_400_000;

/**
 * Posts or updates one day's report. The timer posts it (`due`); after that, whatever changes updates it.
 * An older day that was never posted is posted once every site is in.
 */
async function refreshReport(date: string, due = false) {
  const admin = requireServiceClient();
  let last = "";
  // Read again after posting: another site may have come in meanwhile.
  for (let i = 0; i < 4; i++) {
    const { data, error } = await admin.rpc("site_report_data", { p_date: date });
    if (error) throw error;
    const now = JSON.stringify(data);
    if (!data || now === last) return;
    const { posted, readings, insolation } = data as unknown as { posted: boolean; readings: SiteDay[]; insolation: Record<string, number> };
    const report = buildSiteReport(date, readings, new Map(Object.entries(insolation).map(([k, v]) => [k as SiteKey, Number(v)])));
    if (!posted && !due && !(report.complete && Date.now() >= postsAt(date))) return;
    const res = await admin.rpc("post_site_report", { p_date: date, p_body: report.text, p_card: report.card as unknown as Json });
    if (res.error) throw res.error;
    if (!posted) logger.info("site_report.posted", { date });
    last = JSON.stringify({ ...(data as object), posted: true });
  }
}

/** The report at its time, with the missing sites as "Pending". Entries that come later update it. */
export const postDueReport = (date: string) => refreshReport(date, true);

/**
 * Keeps a filled daily generation or insolation form for the all-sites report. Runs after the
 * member has their answer; a problem here never affects the entry itself.
 */
export async function recordForSiteReport(target: FormTarget, caller: Caller, values: FormValues, messageId: string, said = "", asked?: Promise<FormField[] | null>) {
  try {
    const reading = readSiteForm((await asked) ?? (await openFields(target, caller, values)) ?? guessFields(values, said), values);
    if (!reading) {
      // Another form altogether, or a daily entry whose site or date can't be told.
      if (Object.keys(values).some((k) => /^inv/i.test(k))) logger.warn("site_report.unreadable", { form: target.formId });
      return;
    }
    const { data: days, error } = await requireServiceClient().rpc("save_site_reading", {
      p_message_id: messageId,
      p_date: reading.date,
      p_reading: reading.day as unknown as Json,
      p_insolation: reading.insolation as unknown as Json,
    });
    if (error) throw error;
    for (const day of days ?? []) await refreshReport(day);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    logger.error("site_report.failed", { form: target.formId, code: err.code ?? "unknown", error: String(err.message ?? e).slice(0, 200) });
  }
}
