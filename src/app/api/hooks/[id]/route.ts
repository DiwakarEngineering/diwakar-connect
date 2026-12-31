import { NextResponse } from "next/server";
import { ApiError, enforceRateLimit, handler, parseJson, requireServiceClient } from "@/lib/api";
import { isMultipart, postWebhookFile } from "@/lib/webhook-files.server";
import { isUuid } from "@/lib/ids";
import { webhookPostSchema } from "@/lib/validation";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Incoming webhook: another company app (e.g. Diwakar Suite's daily Team
 * Performance) posts a message, optionally with a table card, into a team
 * channel.
 *
 *   POST /api/hooks/<id>
 *   Authorization: Bearer <secret>
 *   { "text": "...", "card": { "type": "table", "title": "...", "columns": [...], "rows": [[...]] }, "key": "daily-report-2026-12-09" }
 *
 * With a "key", a later post with the same key updates the earlier card in
 * place (e.g. the daily report filling in sites that reported late).
 *
 * A file (a report PDF from Google Drive) is sent as multipart/form-data instead, with the
 * fields "file", "key" and optionally "text"; the same key is posted only once.
 *
 * The secret is checked in the database (only its hash is stored).
 */
export const POST = handler("hooks.post", async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const denied = new ApiError("forbidden", "Unknown webhook or wrong secret.");
  if (!isUuid(id)) throw denied;
  const auth = request.headers.get("authorization") ?? "";
  const secret = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : (request.headers.get("x-webhook-secret") ?? "").trim();
  if (!secret || secret.length > 200) throw denied;
  enforceRateLimit(`hook:${id}`, 30, 10 * 60_000);

  if (isMultipart(request)) {
    const result = await postWebhookFile(request, id, secret);
    logger.info("hooks.file", { webhook: id, posted: result.posted });
    return NextResponse.json({ ok: true, ...result });
  }

  const input = await parseJson(request, webhookPostSchema, 512 * 1024);
  const admin = requireServiceClient();
  const { data, error } = await admin.rpc("post_incoming_webhook", {
    p_webhook_id: id,
    p_secret: secret,
    p_body: input.text ?? "",
    p_card: input.card ?? null,
    p_key: input.key ?? null,
  });
  if (error) {
    if (error.code === "42501") throw denied;
    if (error.code === "22023") throw new ApiError("invalid_request", error.message);
    logger.error("hooks.post_failed", { webhook: id, code: error.code ?? "unknown" });
    throw new ApiError("server_error", "Couldn't post the message. Please try again.");
  }
  logger.info("hooks.posted", { webhook: id, card: !!input.card, keyed: !!input.key });
  return NextResponse.json({ ok: true, messageId: data });
});
