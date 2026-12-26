import { NextResponse } from "next/server";
import { ApiError, enforceRateLimit, handler, parseJson, requireActiveUser } from "@/lib/api";
import { emptyRequiredList, formDefinitionSchema, formRequestSchema } from "@/lib/app-forms";
import { callFormEndpoint, loadFormTarget } from "@/lib/app-forms.server";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Opens a channel form: asks the other app (e.g. Diwakar Suite) for its fields.
 * Called again with the current answers when a field marked "refresh" changes
 * (e.g. choosing the site decides how many inverter boxes there are).
 *
 *   POST /api/forms/<id>/open   { "values": { ... } }
 */
export const POST = handler("forms.open", async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const caller = await requireActiveUser(request);
  enforceRateLimit(`form-open:${caller.user.id}`, 120, 10 * 60_000);
  const input = await parseJson(request, formRequestSchema);
  const target = await loadFormTarget(id, caller);
  const form = await callFormEndpoint(target, caller, "form.open", input.values ?? {}, formDefinitionSchema);
  const empty = emptyRequiredList(form, input.values);
  if (empty) {
    logger.warn("forms.empty_list", { form: target.formId, field: empty });
    // The Suite decides what each person may choose, by their email address.
    throw new ApiError(
      "upstream_error",
      `Diwakar Suite has nothing under "${empty}" for your account${caller.user.email ? ` (${caller.user.email})` : ""}. Ask the Suite administrator to give this email access there, then try again.`,
    );
  }
  // An optional list with nothing in it is left out.
  form.fields = form.fields.filter((f) => !((f.type === "select" || f.type === "choice") && f.options.length === 0 && !f.required));
  return NextResponse.json({ form }, { headers: { "Cache-Control": "no-store" } });
});
