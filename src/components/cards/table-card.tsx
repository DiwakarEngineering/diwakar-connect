"use client";

import { useState } from "react";
import clsx from "clsx";
import { Download, ExternalLink, Table2 } from "lucide-react";
import type { TableCard } from "@/lib/validation";

const TONES = {
  good: "bg-success-50 text-success-700",
  warn: "bg-warning-50 text-warning-700",
  bad: "bg-danger-50 text-danger-700",
} as const;
const PREVIEW_ROWS = 10;
const ALIGN = { left: "text-left", right: "text-right", center: "text-center" } as const;

function csvCell(v: string) {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** A table posted by another app (e.g. the daily Team Performance from Diwakar Suite), laid out like the sheet. */
export function TableCardView({ card, source }: { card: TableCard; source: string }) {
  const [all, setAll] = useState(false);
  const rows = all ? card.rows : card.rows.slice(0, PREVIEW_ROWS);
  const align = (i: number) => card.columns[i]?.align ?? "left";

  function downloadCsv() {
    const lines = [card.columns.map((c) => csvCell(c.header)).join(","), ...card.rows.map((r) => card.columns.map((_, i) => csvCell(r[i] ?? "")).join(","))];
    // BOM so Excel opens Hindi names and the ₹ sign correctly.
    const url = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${[card.title, card.subtitle].filter(Boolean).join(" ").replace(/[^\w\- ]+/g, "").trim() || "table"}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="mt-1 max-w-full overflow-hidden rounded-2xl border border-line bg-white shadow-card">
      <div className="flex items-start gap-3 border-b border-line bg-brand-50 px-3.5 py-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white">
          <Table2 className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-brand-700">{source}</div>
          <div className="text-sm font-bold text-ink-900">{card.title}</div>
          {card.subtitle ? <div className="text-xs text-ink-600">{card.subtitle}</div> : null}
        </div>
      </div>

      {card.summary?.length ? (
        <dl className="grid grid-cols-2 gap-2 border-b border-line px-3.5 py-2.5 sm:grid-cols-4">
          {card.summary.map((s) => (
            <div key={s.label} className="min-w-0 rounded-xl bg-canvas px-2.5 py-1.5">
              <dt className="truncate text-[11px] font-medium text-ink-500">{s.label}</dt>
              <dd className="truncate text-sm font-bold text-ink-900" title={s.value}>
                {s.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      <div className="max-h-[480px] overflow-auto">
        <table className="w-max min-w-full border-collapse text-xs">
          <thead className="sticky top-0 z-[1]">
            <tr>
              {card.columns.map((c, i) => (
                <th key={i} scope="col" className={clsx("whitespace-nowrap border border-brand-700 bg-brand-600 px-2 py-1.5 font-semibold text-white", ALIGN[align(i)])}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={card.columns.length} className="px-3 py-4 text-center text-ink-500">
                  Nothing to show.
                </td>
              </tr>
            ) : (
              rows.map((r, ri) => (
                <tr key={ri} className={ri % 2 ? "bg-canvas" : "bg-white"}>
                  {card.columns.map((_, ci) => {
                    const v = r[ci] ?? "";
                    const tone = card.tones?.[v];
                    return (
                      <td key={ci} className={clsx("border border-line px-2 py-1 text-ink-800", ALIGN[align(ci)], ci === card.columns.length - 1 && card.columns.length > 3 ? "min-w-[180px] max-w-[320px]" : "whitespace-nowrap", align(ci) === "right" && "tabular-nums")}>
                        {tone ? <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-semibold", TONES[tone])}>{v}</span> : v}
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
          {card.rows.length} {card.rows.length === 1 ? "row" : "rows"}
          {card.footer ? ` · ${card.footer}` : ""}
        </span>
        {card.rows.length > PREVIEW_ROWS ? (
          <button type="button" onClick={() => setAll((v) => !v)} className="rounded-lg px-2 py-1 font-medium text-brand-700 hover:bg-brand-50">
            {all ? "Show fewer" : `Show all ${card.rows.length}`}
          </button>
        ) : null}
        <button type="button" onClick={downloadCsv} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900">
          <Download className="h-3.5 w-3.5" aria-hidden="true" /> Excel (CSV)
        </button>
        {card.link ? (
          <a href={card.link.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900">
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> {card.link.label}
          </a>
        ) : null}
      </div>
    </div>
  );
}
