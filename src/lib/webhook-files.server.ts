import "server-only";

import { ApiError, requireServiceClient } from "@/lib/api";
import { logger } from "@/lib/logger";

/** The site takes at most 10 MB per request. */
const MAX_FILE_BYTES = 9 * 1024 * 1024;
const KEY = /^[A-Za-z0-9._:-]{1,120}$/;

/** What a report can be: the file's type goes by its first bytes, not by what the sender says. */
const TYPES = [
  { ext: "pdf", mime: "application/pdf", is: (b: Uint8Array) => ascii(b, 0, 5) === "%PDF-" },
  { ext: "png", mime: "image/png", is: (b: Uint8Array) => b[0] === 0x89 && ascii(b, 1, 3) === "PNG" },
  { ext: "jpg", mime: "image/jpeg", is: (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", is: (b: Uint8Array, name: string) => ascii(b, 0, 2) === "PK" && /\.xlsx$/i.test(name) },
];
const ascii = (b: Uint8Array, from: number, length: number) => String.fromCharCode(...b.subarray(from, from + length));

export const isMultipart = (request: Request) => /^multipart\/form-data/i.test(request.headers.get("content-type") ?? "");

/** Posts one file through an incoming webhook. A key that was used before posts nothing. */
export async function postWebhookFile(request: Request, webhookId: string, secret: string): Promise<{ messageId: string | null; posted: boolean }> {
  if (Number(request.headers.get("content-length") ?? "0") > MAX_FILE_BYTES + 64 * 1024) throw new ApiError("invalid_request", "The file is larger than 9 MB.");
  const form = await request.formData().catch(() => {
    throw new ApiError("invalid_request", "The form couldn't be read.");
  });
  const file = form.get("file");
  const key = String(form.get("key") ?? "").trim();
  const text = String(form.get("text") ?? "").trim();
  if (!KEY.test(key)) throw new ApiError("invalid_request", "key: use up to 120 letters, digits and . _ : -");
  if (!file || typeof file === "string" || !file.size) throw new ApiError("invalid_request", "Send the report as \"file\".");
  if (file.size > MAX_FILE_BYTES) throw new ApiError("invalid_request", "The file is larger than 9 MB.");

  const admin = requireServiceClient();
  const fail = (what: string, error: { code?: string; message: string }): never => {
    if (error.code === "42501") throw new ApiError("forbidden", "Unknown webhook or wrong secret.");
    if (error.code === "22023" || error.code === "23514") throw new ApiError("invalid_request", error.message);
    if (error.code === "PGRST202") throw new ApiError("not_configured", "Connect's database needs the webhook files update (20261231000100_webhook_files.sql).");
    logger.error("hooks.file_failed", { webhook: webhookId, step: what, code: error.code ?? "unknown" });
    throw new ApiError("server_error", "Couldn't post the file. Please try again.");
  };

  const target = await admin.rpc("webhook_file_target", { p_webhook_id: webhookId, p_secret: secret, p_key: key });
  if (target.error) fail("target", target.error);
  const to = target.data?.[0];
  if (!to) throw new ApiError("server_error", "Couldn't post the file. Please try again.");
  if (to.already_posted) return { messageId: to.message_id, posted: false };

  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = TYPES.find((t) => t.is(bytes, file.name));
  if (!type) throw new ApiError("invalid_request", "Only PDF, PNG, JPG and XLSX files can be posted.");
  let name = file.name.replace(/[\u0000-\u001f/\\]+/g, " ").trim().slice(-200) || "report";
  if (!new RegExp(type.ext === "jpg" ? "\\.jpe?g$" : `\\.${type.ext}$`, "i").test(name)) name += `.${type.ext}`;

  const path = `${to.conversation_id}/app/${crypto.randomUUID()}.${type.ext}`;
  const files = admin.storage.from("attachments");
  const uploaded = await files.upload(path, bytes, { contentType: type.mime, upsert: false });
  if (uploaded.error) fail("upload", { message: uploaded.error.message });

  const saved = await admin.rpc("post_webhook_file", {
    p_webhook_id: webhookId,
    p_secret: secret,
    p_key: key,
    p_body: text,
    p_object_path: path,
    p_file_name: name,
    p_mime_type: type.mime,
    p_size_bytes: bytes.length,
  });
  const row = saved.data?.[0];
  if (saved.error || !row?.posted) await files.remove([path]);
  if (saved.error) fail("post", saved.error);
  return { messageId: row?.message_id ?? null, posted: !!row?.posted };
}
