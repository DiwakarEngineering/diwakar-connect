"use client";

import { useState } from "react";
import clsx from "clsx";
import { Camera, ExternalLink, FileSpreadsheet, FileText, Table2 } from "lucide-react";
import type { TableCard } from "@/lib/validation";
import { useToast } from "@/components/ui/toast";

const TONES = {
  good: "bg-success-50 text-success-700",
  warn: "bg-warning-50 text-warning-700",
  bad: "bg-danger-50 text-danger-700",
} as const;
/** The all-sites daily report ("style": "report"): whole rows coloured, as in the O&M team's sheet. */
const ROW_TONES = {
  good: "bg-[#DCF5E7]",
  warn: "bg-[#FFF5C9]",
  bad: "bg-[#FFE3E2]",
  total: "bg-[#D2EFE9] font-bold",
} as const;
const PREVIEW_ROWS = 10;
const ALIGN = {
  left: "text-left",
  right: "text-right",
  center: "text-center",
} as const;

function fileName(card: TableCard, ext: string) {
  return `${
    [card.title, card.subtitle?.split("·")[0]]
      .filter(Boolean)
      .join(" ")
      .replace(/[^\w\- ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "table"
  }.${ext}`;
}

const BAND_TEXT = { good: "text-[#12613E]", warn: "text-[#755500]", bad: "text-[#972E35]" } as const;

/** The top of the all-sites daily report: title and date, the day's figures, and the sites by colour band. */
function ReportHead({ card }: { card: TableCard }) {
  return (
    <div className="space-y-2.5 px-3 pb-3 pt-3.5 text-[#153747]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <h3 className="text-lg font-bold leading-tight">{card.title}</h3>
        <span className="text-sm font-bold">{card.subtitle}</span>
      </div>
      <p className="flex flex-wrap gap-y-0.5 text-xs">
        {card.summary?.map((s, i) => (
          <span key={s.label} className={clsx(i > 0 && "ml-3 border-l border-[#153747]/40 pl-3")}>
            {s.label === "Sites" ? `${s.value} sites` : `${s.label} ${s.value}`}
          </span>
        ))}
      </p>
      <div className="grid gap-1.5 sm:grid-cols-3">
        {card.bands?.map((b) => (
          <section key={b.label} aria-label={`${b.label}: ${b.title}`} className={clsx("px-2.5 py-2 text-xs", ROW_TONES[b.tone])}>
            <div className={clsx("flex items-baseline justify-between gap-2 font-bold", BAND_TEXT[b.tone])}>
              <span>
                {b.label} / {b.title} <span className="whitespace-nowrap">{b.range}</span>
              </span>
              <span className="tabular-nums">{String(b.items.length).padStart(2, "0")}</span>
            </div>
            <ul className="mt-1.5 space-y-0.5">
              {b.items.length === 0 ? <li>No sites</li> : null}
              {b.items.map((s) => (
                <li key={s.name} className="flex justify-between gap-2">
                  <span className="min-w-0 truncate">{s.name}</span>
                  <span className={clsx("font-bold tabular-nums", BAND_TEXT[b.tone])}>{s.value}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

/** A table posted by another app (e.g. the daily Team Performance from Diwakar Suite), laid out like the sheet. */
export function TableCardView({
  card,
  source,
  intro,
}: {
  card: TableCard;
  source: string;
  intro?: string;
}) {
  const { push } = useToast();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"excel" | "snapshot" | "pdf" | null>(null);
  const report = card.style === "report";
  const flagged = new Set((card.flags ?? []).map(([r, c]) => `${r}:${c}`));
  const rows = all || report ? card.rows : card.rows.slice(0, PREVIEW_ROWS);
  const align = (i: number) => card.columns[i]?.align ?? "left";
  const note = `System-generated report from ${source}, shared in Diwakar Connect.`;

  /** The whole table as a real Excel file (.xlsx), styled like the sheet. */
  async function downloadExcel() {
    setBusy("excel");
    try {
      const [{ buildXlsx }, { downloadBlob }] = await Promise.all([
        import("@/lib/xlsx"),
        import("@/lib/table-snapshot"),
      ]);
      const data = buildXlsx({
        sheetName: card.title,
        ...card,
        intro: showIntro ? introText : undefined,
        footer: [card.footer, note].filter(Boolean).join(" · "),
      });
      downloadBlob(
        new Blob([data as BlobPart], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        fileName(card, "xlsx"),
      );
    } catch (e) {
      push({
        tone: "error",
        title: "Couldn't make the Excel file",
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  }

  /** Every row as one picture: downloaded, and copied for pasting into WhatsApp or an email. */
  async function snapshot() {
    setBusy("snapshot");
    try {
      const { tableSnapshot, downloadBlob, copyImage } =
        await import("@/lib/table-snapshot");
      const blob = card.bands ? await (await import("@/lib/report-page")).reportPicture(card, source) : await tableSnapshot(card, note);
      downloadBlob(blob, fileName(card, "png"));
      const copied = await copyImage(blob);
      push({
        tone: "success",
        title: "Snapshot saved",
        description: copied
          ? "The picture is downloaded and copied: paste it into WhatsApp or an email."
          : "The picture is in your downloads.",
      });
    } catch (e) {
      push({
        tone: "error",
        title: "Couldn't take the snapshot",
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setBusy(null);
    }
  }

  /** The daily report as a one-page PDF, in the O&M team's format. */
  async function downloadPdf() {
    setBusy("pdf");
    try {
      const [{ reportPdf }, { downloadBlob }] = await Promise.all([import("@/lib/report-page"), import("@/lib/table-snapshot")]);
      downloadBlob(await reportPdf(card, source), fileName(card, "pdf"));
    } catch (e) {
      push({ tone: "error", title: "Couldn't make the PDF", description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  }

  // The note the app sent with the table (e.g. "Dear Team, please find below..."); not when it only repeats the title.
  const introText = intro?.trim();
  const showIntro =
    !!introText &&
    introText !== card.title &&
    introText !== [card.title, card.subtitle].filter(Boolean).join(" · ");

  return (
    <>
      {showIntro ? (
        <p className="mb-1.5 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-ink-900">
          {introText}
        </p>
      ) : null}
      <div className="mt-1 max-w-full overflow-hidden rounded-2xl border border-line bg-white shadow-card">
        {card.bands ? <ReportHead card={card} /> : (
        <div className="flex items-start gap-3 border-b border-line bg-brand-50 px-3.5 py-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white">
            <Table2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-brand-700">
              {source}
            </div>
            <div className="text-sm font-bold text-ink-900">{card.title}</div>
            {card.subtitle ? (
              <div className="text-xs text-ink-600">{card.subtitle}</div>
            ) : null}
          </div>
        </div>
        )}

        {card.summary?.length && !card.bands ? (
          <dl className={clsx("grid grid-cols-2 gap-2 border-b border-line px-3.5 py-2.5", card.summary.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-4")}>
            {card.summary.map((s) => (
              <div
                key={s.label}
                className="min-w-0 rounded-xl bg-canvas px-2.5 py-1.5"
              >
                <dt className="truncate text-[11px] font-medium text-ink-500">
                  {s.label}
                </dt>
                <dd
                  className="truncate text-sm font-bold text-ink-900"
                  title={s.value}
                >
                  {s.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}

        <div className={clsx("overflow-auto", card.bands ? "px-3" : report ? "max-h-[640px]" : "max-h-[480px]")}>
          <table className={clsx("border-collapse", card.bands ? "w-full min-w-[760px] text-[11px] text-[#153747]" : "w-max min-w-full text-xs")}>
            <thead className="sticky top-0 z-[1]">
              <tr>
                {card.columns.map((c, i) => (
                  <th
                    key={i}
                    scope="col"
                    className={clsx(
                      "border py-1.5 font-semibold text-white",
                      card.bands ? "px-1" : "px-2",
                      report ? "max-w-[110px] border-[#153747] bg-[#153747] align-middle leading-tight" : "whitespace-nowrap border-brand-700 bg-brand-600",
                      report && !card.bands && "min-w-[64px]",
                      ALIGN[align(i)],
                    )}
                  >
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={card.columns.length}
                    className="px-3 py-4 text-center text-ink-500"
                  >
                    Nothing to show.
                  </td>
                </tr>
              ) : (
                rows.map((r, ri) => (
                  <tr key={ri} className={card.rowTones?.[ri] ? ROW_TONES[card.rowTones[ri]] : ri % 2 ? "bg-canvas" : "bg-white"}>
                    {card.columns.map((_, ci) => {
                      const v = r[ci] ?? "";
                      // In a coloured row the row says it already.
                      const tone = card.rowTones?.[ri] ? undefined : card.tones?.[v];
                      return (
                        <td
                          key={ci}
                          className={clsx(
                            card.bands ? "border-b-2 border-white px-1 py-2" : "border px-2",
                            card.bands ? null : report ? "border-white/60 py-1.5" : "border-line py-1",
                            flagged.has(`${ri}:${ci}`) ? "text-[#B94313]" : card.bands ? "text-[#153747]" : "text-ink-800",
                            card.columns[ci]?.bold && card.rowTones?.[ri] !== "total" && "font-semibold",
                            ALIGN[align(ci)],
                            ci === card.columns.length - 1 &&
                              card.columns.length > 3
                              ? card.bands
                                ? "min-w-[155px] leading-snug"
                                : report
                                ? "min-w-[260px] max-w-[360px]"
                                : "min-w-[180px] max-w-[320px]"
                              : card.bands && ci === 1
                                ? "leading-snug"
                                : v.includes("\n")
                                  ? "whitespace-pre leading-snug"
                                  : "whitespace-nowrap",
                            align(ci) === "right" && "tabular-nums",
                          )}
                        >
                          {tone ? (
                            <span
                              className={clsx(
                                "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                                TONES[tone],
                              )}
                            >
                              {v}
                            </span>
                          ) : (
                            v
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3.5 py-2 text-xs text-ink-500">
          <span className="min-w-0 flex-1">
            {report && card.footer ? card.footer : `${card.rows.length} ${card.rows.length === 1 ? "row" : "rows"}${card.footer ? ` · ${card.footer}` : ""}`}
          </span>
          {card.rows.length > PREVIEW_ROWS && !report ? (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              className="rounded-lg px-2 py-1 font-medium text-brand-700 hover:bg-brand-50"
            >
              {all ? "Show fewer" : `Show all ${card.rows.length}`}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void snapshot()}
            title="Save every row as one picture"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-60"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />{" "}
            {busy === "snapshot" ? "Saving..." : "Snapshot"}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void downloadExcel()}
            title="Download every row as an Excel file"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-60"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />{" "}
            {busy === "excel" ? "Preparing..." : "Excel"}
          </button>
          {card.bands ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void downloadPdf()}
              title="Download the report as a PDF"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900 disabled:opacity-60"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />{" "}
              {busy === "pdf" ? "Preparing..." : "PDF"}
            </button>
          ) : null}
          {card.link ? (
            <a
              href={card.link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{" "}
              {card.link.label}
            </a>
          ) : null}
        </div>
      </div>
    </>
  );
}
