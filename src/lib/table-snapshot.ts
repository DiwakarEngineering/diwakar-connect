// A table card drawn as one picture (every row, not just the preview), laid
// out like the Suite's own snapshots: a title, a date line, the summary, an
// orange header row and one gridded row per record. Drawn on a canvas, so it
// needs no library and can be shared on WhatsApp or by email as a plain PNG.

import type { TableCard } from "@/lib/validation";

const FONT = 'Calibri, Carlito, "Segoe UI", Arial, sans-serif';
const PAD = 7;
const LINE = 18;
const ORANGE = "#C84C0A";
const GRID = "#D5D9E0";
const TONE = {
  good: { bg: "#ECFBF1", fg: "#166534" },
  warn: { bg: "#FFF8E6", fg: "#92400E" },
  bad: { bg: "#FEF1F1", fg: "#9F1F1F" },
} as const;

const ROW_TONE = { good: "#DCF5E7", warn: "#FFF5C9", bad: "#FFE3E2", total: "#D2EFE9" } as const;
const NAVY = "#153747";

/** Split text into lines that fit the width (keeps the line breaks it already has). */
export function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  if (!text) return [""];
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= width || !line) line = next;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

/** The whole table as a PNG. `note` is printed under it (e.g. "System-generated report"). */
export async function tableSnapshot(card: TableCard, note: string): Promise<Blob> {
  const report = card.style === "report";
  const flagged = new Set((card.flags ?? []).map(([r, c]) => `${r}:${c}`));
  const bold = (ri: number, ci: number) => card.rowTones?.[ri] === "total" || !!card.columns[ci]?.bold;
  const margin = 18;
  const scale = 2; // sharp on phones and when zoomed
  const probe = document.createElement("canvas").getContext("2d")!;

  // Column widths: the longest cell (or header word), within limits.
  probe.font = `14px ${FONT}`;
  const widths = card.columns.map((c, i) => {
    probe.font = c.bold ? `bold 14px ${FONT}` : `14px ${FONT}`;
    const last = i === card.columns.length - 1 && card.columns.length > 3;
    const cellW = Math.max(0, ...card.rows.map((r) => probe.measureText(String(r[i] ?? "")).width));
    probe.font = `bold 14px ${FONT}`;
    const headW = Math.max(...c.header.split(/\s+/).map((w) => probe.measureText(w).width), probe.measureText(c.header).width * (report ? 0.75 : 0.6));
    probe.font = `14px ${FONT}`;
    return Math.ceil(Math.min(last ? (report ? 420 : 300) : 220, Math.max(60, cellW, headW) + PAD * 2 + 4));
  });
  const tableW = Math.max(widths.reduce((s, w) => s + w, 0), 560);
  if (widths.length) widths[widths.length - 1]! += tableW - widths.reduce((s, w) => s + w, 0);

  // Measure: every row is as tall as its longest wrapped cell.
  const cells = card.rows.map((r) => card.columns.map((_, ci) => wrap(probe, String(r[ci] ?? ""), widths[ci]! - PAD * 2)));
  const rowH = cells.map((cs) => Math.max(...cs.map((l) => l.length)) * LINE + 9);
  probe.font = `bold 14px ${FONT}`;
  const heads = card.columns.map((c, i) => wrap(probe, c.header, widths[i]! - PAD * 2));
  const headH = Math.max(...heads.map((l) => l.length)) * LINE + 12;

  const summary = card.summary ?? [];
  const perRow = Math.max(1, Math.min(summary.length, Math.floor(tableW / 190)));
  const statW = tableW / perRow;
  const summaryH = summary.length ? Math.ceil(summary.length / perRow) * 50 + 10 : 0;
  const titleH = 36;
  const dateH = card.subtitle ? 26 : 0;
  const emptyH = card.rows.length ? 0 : 40;
  probe.font = `italic 12px ${FONT}`;
  const notes = [card.footer, note].filter(Boolean).flatMap((t) => wrap(probe, t!, tableW));
  const noteH = notes.length * 17 + 12;
  const height = margin * 2 + titleH + dateH + summaryH + headH + rowH.reduce((s, h) => s + h, 0) + emptyH + noteH;
  const width = margin * 2 + tableW;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "top";
  const box = (x: number, top: number, w: number, h: number, stroke = GRID) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, top + 0.5, w, h);
  };

  const x0 = margin;
  let y = margin;

  // Title and date, centred across the table.
  ctx.textAlign = "center";
  ctx.fillStyle = report ? NAVY : "#A33D08";
  ctx.font = `bold 21px ${FONT}`;
  ctx.fillText(card.title, x0 + tableW / 2, y + 7);
  y += titleH;
  if (card.subtitle) {
    ctx.fillStyle = "#1F2633";
    ctx.font = `bold 15px ${FONT}`;
    ctx.fillText(card.subtitle, x0 + tableW / 2, y + 2);
    y += dateH;
  }

  // Summary tiles.
  if (summary.length) {
    y += 4;
    summary.forEach((s, i) => {
      const sx = x0 + (i % perRow) * statW;
      const sy = y + Math.floor(i / perRow) * 50;
      ctx.fillStyle = report ? "#EFF6F8" : "#FFF5ED";
      ctx.fillRect(sx + 3, sy, statW - 6, 44);
      ctx.textAlign = "left";
      ctx.fillStyle = "#6B7486";
      ctx.font = `12px ${FONT}`;
      ctx.fillText(s.label, sx + 12, sy + 6, statW - 24);
      ctx.fillStyle = "#0E1422";
      ctx.font = `bold 16px ${FONT}`;
      ctx.fillText(s.value, sx + 12, sy + 22, statW - 24);
    });
    y += summaryH - 4;
  }

  // Header row, white bold text.
  ctx.fillStyle = report ? NAVY : ORANGE;
  ctx.fillRect(x0, y, tableW, headH);
  ctx.font = `bold 14px ${FONT}`;
  ctx.fillStyle = "#ffffff";
  let x = x0;
  card.columns.forEach((c, i) => {
    const al = c.align ?? "left";
    ctx.textAlign = al;
    const tx = al === "right" ? x + widths[i]! - PAD : al === "center" ? x + widths[i]! / 2 : x + PAD;
    heads[i]!.forEach((l, j) => ctx.fillText(l, tx, y + 6 + j * LINE));
    x += widths[i]!;
  });
  y += headH;

  // One row per record; band cells coloured like the card.
  card.rows.forEach((r, ri) => {
    let cx = x0;
    const rowTone = card.rowTones?.[ri];
    if (rowTone || ri % 2) {
      ctx.fillStyle = rowTone ? ROW_TONE[rowTone] : "#F6F7F9";
      ctx.fillRect(x0, y, tableW, rowH[ri]!);
    }
    card.columns.forEach((c, ci) => {
      const v = String(r[ci] ?? "");
      const tone = rowTone ? undefined : card.tones?.[v];
      if (tone) {
        ctx.fillStyle = TONE[tone].bg;
        ctx.fillRect(cx, y, widths[ci]!, rowH[ri]!);
      }
      box(cx, y, widths[ci]!, rowH[ri]!, report ? "#FFFFFF" : GRID);
      const al = c.align ?? "left";
      ctx.textAlign = al;
      ctx.fillStyle = tone ? TONE[tone].fg : flagged.has(`${ri}:${ci}`) ? "#B93A05" : "#1F2633";
      ctx.font = tone || bold(ri, ci) ? `bold 14px ${FONT}` : `14px ${FONT}`;
      const tx = al === "right" ? cx + widths[ci]! - PAD : al === "center" ? cx + widths[ci]! / 2 : cx + PAD;
      cells[ri]![ci]!.forEach((l, j) => ctx.fillText(l, tx, y + 5 + j * LINE));
      cx += widths[ci]!;
    });
    y += rowH[ri]!;
  });
  if (!card.rows.length) {
    ctx.fillStyle = "#6B7486";
    ctx.textAlign = "center";
    ctx.font = `14px ${FONT}`;
    ctx.fillText("Nothing to show.", x0 + tableW / 2, y + 12);
    box(x0, y, tableW, emptyH);
    y += emptyH;
  }

  // Footer and the "system-generated" note.
  y += 10;
  ctx.textAlign = "left";
  ctx.fillStyle = "#6B7486";
  ctx.font = `italic 12px ${FONT}`;
  notes.forEach((l, i) => ctx.fillText(l, x0, y + i * 17));

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be made."))), "image/png"));
}

/** Download a file made in the browser. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Put a picture on the clipboard (for pasting into WhatsApp or an email). True when copied. */
export async function copyImage(blob: Blob): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    }
  } catch {
    /* the download is enough */
  }
  return false;
}
