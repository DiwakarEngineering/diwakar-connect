import "server-only";

import { requireServiceClient, type Caller } from "@/lib/api";
import { formDefinitionSchema, type FormField, type FormValues } from "@/lib/app-forms";
import { callFormEndpoint, type FormTarget } from "@/lib/app-forms.server";
import { logger } from "@/lib/logger";
import { buildSiteReport, readSiteForm, REPORT_SITES, type SiteDay } from "@/lib/site-report";
import { siteKey, type SiteKey } from "@/lib/site-reasons";
import type { Json } from "@/lib/database.types";

/** The form's fields, to know which box is which site's or inverter's. */
async function fieldsOf(target: FormTarget, caller: Caller, values: FormValues, said: string): Promise<FormField[]> {
  for (let i = 0; i < 2; i++) {
    try {
      return (await callFormEndpoint(target, caller, "form.open", values, formDefinitionSchema)).fields;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  // The other app stopped answering: go by the answers' own names (date, site, inv_01, outages...)
  // and the site named in what it said when it saved the entry.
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

/** Posts or updates one day's report: first when every site is in, then whenever something changes. */
async function refreshReport(date: string) {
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
    if (!report.complete && !posted) return;
    const res = await admin.rpc("post_site_report", { p_date: date, p_body: report.text, p_card: report.card as unknown as Json });
    if (res.error) throw res.error;
    if (!posted) logger.info("site_report.posted", { date });
    last = JSON.stringify({ ...(data as object), posted: true });
  }
}

/**
 * Keeps a filled daily generation or insolation form for the all-sites report. Runs after the
 * member has their answer; a problem here never affects the entry itself.
 */
export async function recordForSiteReport(target: FormTarget, caller: Caller, values: FormValues, messageId: string, said = "") {
  try {
    const reading = readSiteForm(await fieldsOf(target, caller, values, said), values);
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
