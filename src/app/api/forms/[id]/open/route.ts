import { NextResponse } from "next/server";
import { enforceRateLimit, handler, parseJson, requireActiveUser } from "@/lib/api";
import { formDefinitionSchema, formRequestSchema } from "@/lib/app-forms";
import { callFormEndpoint, loadFormTarget } from "@/lib/app-forms.server";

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
  return NextResponse.json({ form }, { headers: { "Cache-Control": "no-store" } });
});
