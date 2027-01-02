// The all-sites daily report as a page, to the measurements of the O&M team's
// "Solar Daily Generation Performance Report" PDF (1080 x 934 points): used for
// the Snapshot picture and the PDF. Drawn on a canvas, so it needs no library
// and shows any script (remarks in Hindi, too).

import type { TableCard } from "@/lib/validation";
import { wrap } from "@/lib/table-snapshot";

const W = 1080;
const H = 934;
const LEFT = 24;
const WIDTH = W - LEFT * 2;
const FONT = 'Helvetica, Arial, "Liberation Sans", "Noto Sans Devanagari", sans-serif';
const NAVY = "#153747";
export const BAND_COLORS = {
  good: { bg: "#DCF5E7", fg: "#12613E" },
  warn: { bg: "#FFF5C9", fg: "#755500" },
  bad: { bg: "#FFE3E2", fg: "#972E35" },
  total: { bg: "#D2EFE9", fg: NAVY },
} as const;
const FLAG = "#B94313";
/** Where each of the report's 12 columns starts. Any other table gets its widths from its own text. */
const REPORT_COLS = [24, 54, 200, 265, 331, 407, 475, 513, 571, 625, 692, 743, 1056];
const GAP = 0.6;

const cellLines = (value: unknown) => String(value ?? "").split("\n");
/** "DC capacity (kWp)": the unit goes on its own line, except in "PR (%)". */
const headerLines = (header: string) => {
  const unit = /^(.{5,}) (\(.+\))$/.exec(header);
  return unit ? [unit[1]!, unit[2]!] : [header];
};

/** Where each column starts, and where the last one ends: as wide as its text, with the remarks in the space that is left. */
function columnStarts(card: TableCard, ctx: CanvasRenderingContext2D): number[] {
  if (card.columns.length === REPORT_COLS.length - 1) return REPORT_COLS;
  const last = card.columns.length - 1;
  ctx.font = `bold 9px ${FONT}`;
  const widths = card.columns.slice(0, last).map((c, i) => 12 + Math.max(18, ...[...headerLines(c.header), ...card.rows.flatMap((r) => cellLines(r[i]))].map((l) => ctx.measureText(l).width)));
  const used = widths.reduce((s, w) => s + w, 0);
  const room = WIDTH - Math.min(313, Math.max(200, WIDTH - used));
  const starts = [LEFT];
  for (const w of widths) starts.push(starts.at(-1)! + (used > room ? (w * room) / used : w + (room - used) / last));
  return [...starts, LEFT + WIDTH];
}

/** Draws the report; `scale` is pixels per point. `source` is the app that posted it. */
export function drawReportPage(card: TableCard, scale: number, source: string): HTMLCanvasElement {
  const probe = document.createElement("canvas").getContext("2d")!;
  const last = card.columns.length - 1;
  const COLS = columnStarts(card, probe);
  probe.font = `8.4px ${FONT}`;
  const remarks = card.rows.map((r) => wrap(probe, String(r[last] ?? ""), COLS[last + 1]! - COLS[last]! - 10));

  // The bands are as tall as the longest list; the table fills the rest of the page.
  const bands = card.bands ?? [];
  const bandsH = 44 + 15 * Math.max(1, ...bands.map((b) => b.items.length));
  const tableTop = 80 + bandsH + 12;
  const need = [34, ...remarks.map((l, i) => Math.max(34, Math.max(l.length, ...card.rows[i]!.map((v) => cellLines(v).length)) * 11 + 11))];
  const least = need.reduce((s, h) => s + h + GAP, -GAP);
  const tableH = Math.max(860.4 - tableTop, least);
  const heights = need.map((h) => h + (tableH - least) / need.length);
  const pageH = Math.max(H, tableTop + tableH + 73.6);

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(pageH * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  const fill = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  /** Text whose middle is at y. */
  const text = (t: string, x: number, y: number, size: number, o: { bold?: boolean; color?: string; align?: CanvasTextAlign; max?: number } = {}) => {
    ctx.font = `${o.bold ? "bold " : ""}${size}px ${FONT}`;
    ctx.fillStyle = o.color ?? NAVY;
    ctx.textAlign = o.align ?? "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(t, x, y + size * 0.35, o.max);
  };
  fill("#FFFFFF", 0, 0, W, pageH);

  text(card.title, LEFT, 29, 22, { bold: true, max: 780 });
  if (card.subtitle) text(card.subtitle, 1019.6, 30, 16, { bold: true, align: "right" });
  const facts = (card.summary ?? []).map((s) => (s.label === "Sites" ? `${s.value} sites` : `${s.label}   ${s.value}`));
  text(facts.join("      |      "), LEFT + 1, 59, 12, { max: WIDTH });

  const bandW = (WIDTH - 12) / 3;
  bands.forEach((b, i) => {
    const x = LEFT + i * (bandW + 6);
    const c = BAND_COLORS[b.tone];
    fill(c.bg, x, 80, bandW, bandsH);
    text(`${b.label}   /   ${b.title}     ${b.range}`, x + 10, 97, 10, { bold: true, color: c.fg });
    text(String(b.items.length).padStart(2, "0"), x + 321, 97, 11, { bold: true, color: c.fg, align: "right" });
    if (!b.items.length) text("No sites", x + 10, 118, 10);
    b.items.forEach((s, j) => {
      text(s.name, x + 10, 118 + j * 15, 10);
      text(s.value, x + 319.5, 118 + j * 15, 10, { bold: true, color: c.fg, align: "right" });
    });
  });

  let y = tableTop;
  /** Middle of a centred column, or where a left-aligned one starts. */
  const at = (i: number) => (card.columns[i]!.align === "center" ? (COLS[i]! + COLS[i + 1]!) / 2 : COLS[i]! + (i === last ? 6 : 5));
  const align = (i: number): CanvasTextAlign => (card.columns[i]!.align === "center" ? "center" : "left");
  fill(NAVY, LEFT, y, WIDTH, heights[0]!);
  card.columns.forEach((c, i) => {
    const lines = headerLines(c.header);
    lines.forEach((l, j) => text(l, at(i), y + heights[0]! / 2 + (j - (lines.length - 1) / 2) * 11, i === last ? 8.4 : 9, { bold: true, color: "#FFFFFF", align: align(i) }));
  });
  y += heights[0]! + GAP;

  const flagged = new Set((card.flags ?? []).map(([r, c]) => `${r}:${c}`));
  card.rows.forEach((r, ri) => {
    const h = heights[ri + 1]!;
    const tone = card.rowTones?.[ri];
    fill(tone ? BAND_COLORS[tone].bg : "#F4F6F8", LEFT, y, WIDTH, h);
    card.columns.forEach((c, ci) => {
      const color = flagged.has(`${ri}:${ci}`) ? FLAG : NAVY;
      const lines = ci === last ? remarks[ri]! : cellLines(r[ci]);
      lines.forEach((l, j) =>
        text(l, at(ci), y + h / 2 + (j - (lines.length - 1) / 2) * 11, ci === last ? 8.4 : 9, {
          bold: c.bold || tone === "total",
          color,
          align: align(ci),
          max: COLS[ci + 1]! - COLS[ci]! - 4,
        }),
      );
    });
    y += h + GAP;
  });

  if (card.footer) text(card.footer, LEFT, y + 18, 10, { max: WIDTH });
  fill("#EFF6F8", LEFT, pageH - 40, WIDTH, 27);
  // Connect's own report has no link; one from another app names that app.
  text(card.link ? `Source: ${source}, shared in Diwakar Connect` : "Source: Daily generation forms, Diwakar Connect   /   Daily Report", LEFT + 8, pageH - 26.5, 9, { bold: true, color: "#18776B" });
  return canvas;
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be made."))), type, quality));

export const reportPicture = (card: TableCard, source: string) => toBlob(drawReportPage(card, 2, source), "image/png");

/** The report as a one-page PDF: the page as a sharp picture on a sheet of the same size. */
export async function reportPdf(card: TableCard, source: string): Promise<Blob> {
  const canvas = drawReportPage(card, 3, source);
  const jpeg = new Uint8Array(await (await toBlob(canvas, "image/jpeg", 0.92)).arrayBuffer());
  const pageH = ((canvas.height / canvas.width) * W).toFixed(2);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const add = (p: string | Uint8Array) => {
    const bytes = typeof p === "string" ? enc.encode(p) : p;
    parts.push(bytes);
    size += bytes.length;
  };
  const object = (body: string, stream?: Uint8Array) => {
    offsets.push(size);
    add(`${offsets.length} 0 obj\n${body}\n`);
    if (stream) {
      add("stream\n");
      add(stream);
      add("\nendstream\n");
    }
    add("endobj\n");
  };
  const draw = enc.encode(`q ${W} 0 0 ${pageH} 0 0 cm /Page Do Q`);
  add("%PDF-1.4\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${pageH}] /Resources << /XObject << /Page 5 0 R >> >> /Contents 4 0 R >>`);
  object(`<< /Length ${draw.length} >>`, draw);
  object(`<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  const xref = size;
  add(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  add(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: "application/pdf" });
}
