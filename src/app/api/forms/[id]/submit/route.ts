import { NextResponse } from "next/server";
import { ApiError, enforceRateLimit, handler, parseJson, requireActiveUser, requireServiceClient } from "@/lib/api";
import { formRequestSchema, formSubmitResultSchema } from "@/lib/app-forms";
import { callFormEndpoint, loadFormTarget } from "@/lib/app-forms.server";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Sends a channel form's answers to the other app (signed, with the member's
 * identity). The app saves and calculates, then answers with what to post; the
 * post appears in the channel as the member's own message, with its card.
 *
 *   POST /api/forms/<id>/submit   { "values": { ... } }
 *   200 { ok: true, messageId, message? }
 *   422 { ok: false, message?, errors?: { fieldId: "..." } }   (the app refused the answers)
 */
export const POST = handler("forms.submit", async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const caller = await requireActiveUser(request);
  enforceRateLimit(`form-submit:${caller.user.id}`, 30, 10 * 60_000);
  const input = await parseJson(request, formRequestSchema);
  const target = await loadFormTarget(id, caller);
  const result = await callFormEndpoint(target, caller, "form.submit", input.values ?? {}, formSubmitResultSchema);

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, message: result.message ?? "Please check the highlighted answers.", errors: result.errors ?? {} },
      { status: 422 },
    );
  }

  const admin = requireServiceClient();
  const { data, error } = await admin.rpc("post_app_form_submission", {
    p_form_id: target.formId,
    p_user_id: caller.user.id,
    p_body: result.text ?? "",
    p_card: result.card ?? null,
    p_mention_emails: result.mentions ?? [],
  });
  if (error) {
    logger.error("forms.post_failed", { form: target.formId, code: error.code ?? "unknown" });
    // The other app already saved the answers: say so, so nobody fills it twice.
    throw new ApiError("server_error", "Saved in Diwakar Suite, but Connect couldn't post it in the channel.");
  }
  logger.info("forms.submitted", { form: target.formId, card: !!result.card });
  return NextResponse.json({ ok: true, messageId: data, message: result.message ?? null });
});
