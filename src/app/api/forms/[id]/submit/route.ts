import { after, NextResponse } from "next/server";
import { ApiError, enforceRateLimit, handler, parseJson, requireActiveUser, requireServiceClient } from "@/lib/api";
import { formRequestSchema, formSubmitResultSchema } from "@/lib/app-forms";
import { callFormEndpoint, loadEntryForEdit, loadFormTarget } from "@/lib/app-forms.server";
import { logger } from "@/lib/logger";
import { openFields, recordForSiteReport, siteEntryReport } from "@/lib/site-report.server";

export const dynamic = "force-dynamic";

/**
 * Sends a channel form's answers to the other app (signed, with the member's
 * identity). The app saves and calculates, then answers with what to post; the
 * post appears in the channel as the member's own message, with its card.
 *
 *   POST /api/forms/<id>/submit   { "values": { ... }, "editMessageId"?: "<post being corrected>" }
 *
 * With editMessageId the answers correct an earlier entry: the other app is told
 * (entry.editing) so it replaces its saved entry, and the post and its card are
 * updated in place instead of posting again.
 *   200 { ok: true, messageId, message? }
 *   422 { ok: false, message?, errors?: { fieldId: "..." } }   (the app refused the answers)
 */
export const POST = handler("forms.submit", async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const caller = await requireActiveUser(request);
  enforceRateLimit(`form-submit:${caller.user.id}`, 30, 10 * 60_000);
  const input = await parseJson(request, formRequestSchema);
  const target = await loadFormTarget(id, caller);
  const entry = input.editMessageId ? await loadEntryForEdit(input.editMessageId, target.formId, caller) : undefined;
  const values = input.values ?? {};
  const fields = openFields(target, caller, values);
  const result = await callFormEndpoint(target, caller, "form.submit", values, formSubmitResultSchema, entry);

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, message: result.message ?? "Please check the highlighted answers.", errors: result.errors ?? {} },
      { status: 422 },
    );
  }

  // A site's daily readings are posted with that site's report, so everyone sees it is filled.
  const said = `${result.card?.title ?? ""} ${result.text ?? ""}`;
  const site = await siteEntryReport(fields, values, said);
  const text = result.text || site?.text || "";
  const card = site ? { ...site.card, link: result.card?.link } : (result.card ?? null);

  const admin = requireServiceClient();
  const { data, error } = entry
    ? await admin.rpc("update_app_form_submission", {
        p_message_id: entry.messageId,
        p_user_id: caller.user.id,
        p_body: text,
        p_card: card,
        p_mention_emails: result.mentions ?? [],
        p_answers: values,
      })
    : await admin.rpc("post_app_form_submission", {
        p_form_id: target.formId,
        p_user_id: caller.user.id,
        p_body: text,
        p_card: card,
        p_mention_emails: result.mentions ?? [],
        p_answers: values,
      });
  if (error) {
    logger.error("forms.post_failed", { form: target.formId, code: error.code ?? "unknown" });
    // The other app already saved the answers: say so, so nobody fills it twice.
    throw new ApiError("server_error", "Saved in Diwakar Suite, but Connect couldn't post it in the channel.");
  }
  logger.info(entry ? "forms.entry_corrected" : "forms.submitted", { form: target.formId, card: !!card });
  // The all-sites daily report: posted once every site is in, updated by corrections.
  if (data) after(() => recordForSiteReport(target, caller, values, data, said, fields));
  return NextResponse.json({ ok: true, messageId: data, edited: !!entry, message: result.message ?? null });
});
