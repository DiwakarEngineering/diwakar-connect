import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { addDays, indiaDay } from "@/lib/attendance";
import { getServiceRoleKey } from "@/lib/env.server";
import { logger } from "@/lib/logger";
import { postDueReport } from "@/lib/site-report.server";

export const dynamic = "force-dynamic";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Posts yesterday's all-sites report with whatever has been filled in. Called at 11:30 AM by the site's
 * own timer (cloudflare-worker.mjs), which proves itself with the server's service key.
 */
export async function POST(request: Request) {
  const key = getServiceRoleKey();
  if (!key) return NextResponse.json({ error: { code: "not_configured", message: "The server isn't set up." } }, { status: 503 });
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${key}`))) {
    return NextResponse.json({ error: { code: "forbidden", message: "Not allowed." } }, { status: 401 });
  }
  const date = addDays(indiaDay(Date.now()), -1);
  try {
    await postDueReport(date);
    return NextResponse.json({ ok: true, date });
  } catch (e) {
    const err = e as { code?: string; message?: string };
    logger.error("site_report.due_failed", { date, code: err.code ?? "unknown", error: String(err.message ?? e).slice(0, 200) });
    return NextResponse.json({ error: { code: "failed", message: "The report wasn't posted." } }, { status: 500 });
  }
}
