/**
 * A small .xlsx (Excel) writer for table cards: one sheet with a title block,
 * summary, an orange header row, zebra rows, coloured tone cells and a footer.
 * No dependency: the workbook XML is packed into an uncompressed ZIP.
 */

export type XlsxTable = {
  sheetName: string;
  title: string;
  subtitle?: string;
  intro?: string;
  summary?: { label: string; value: string }[];
  bands?: { label: string; title: string; range: string; items: { name: string; value: string }[] }[];
  columns: { header: string; align?: "left" | "right" | "center" }[];
  rows: string[][];
  tones?: Record<string, "good" | "warn" | "bad">;
  /** The whole row's colour (the all-sites daily report). */
  rowTones?: ("good" | "warn" | "bad" | "total" | null)[];
  footer?: string;
};

// ---------------------------------------------------------------- ZIP (stored)

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(files: { name: string; data: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.data);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, 0, true);
    local.setUint16(12, 0x21, true); // 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, 0, true);
    cd.setUint16(14, 0x21, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---------------------------------------------------------------- Workbook

const esc = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function colName(i: number) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Style indexes (cellXfs order below).
const S = { normal: 0, title: 1, subtitle: 2, header: 3, cell: 4, cellAlt: 5, good: 6, warn: 7, bad: 8, label: 9, value: 10, note: 11, rowGood: 12, rowWarn: 13, rowBad: 14, rowTotal: 15 } as const;
const ALIGN_OFFSET = { left: 0, center: 16, right: 32 } as const; // cell styles repeated per alignment

function styles() {
  const border = '<border><left style="thin"><color rgb="FFE3E7EE"/></left><right style="thin"><color rgb="FFE3E7EE"/></right><top style="thin"><color rgb="FFE3E7EE"/></top><bottom style="thin"><color rgb="FFE3E7EE"/></bottom><diagonal/></border>';
  const headBorder = '<border><left style="thin"><color rgb="FFA33D08"/></left><right style="thin"><color rgb="FFA33D08"/></right><top style="thin"><color rgb="FFA33D08"/></top><bottom style="thin"><color rgb="FFA33D08"/></bottom><diagonal/></border>';
  const fill = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  // fonts: 0 normal, 1 title, 2 subtitle grey, 3 header white bold, 4 good, 5 warn, 6 bad, 7 bold, 8 note italic grey
  const fonts = [
    '<font><sz val="10"/><color rgb="FF1F2633"/><name val="Calibri"/></font>',
    '<font><b/><sz val="15"/><color rgb="FFA33D08"/><name val="Calibri"/></font>',
    '<font><sz val="10"/><color rgb="FF4A5466"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FF166534"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FF92400E"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FF9F1F1F"/><name val="Calibri"/></font>',
    '<font><b/><sz val="11"/><color rgb="FF1F2633"/><name val="Calibri"/></font>',
    '<font><i/><sz val="9"/><color rgb="FF6B7486"/><name val="Calibri"/></font>',
  ];
  // fills: 0 none, 1 gray125 (required), 2 orange, 3 zebra, 4 good, 5 warn, 6 bad, 7 summary, 8-11 coloured rows
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', fill("FFC84C0A"), fill("FFF6F7F9"), fill("FFECFBF1"), fill("FFFFF8E6"), fill("FFFEF1F1"), fill("FFFFF5ED"), fill("FFDCF5E7"), fill("FFFFF5C9"), fill("FFFFE3E2"), fill("FFD2EFE9")];
  const xf = (font: number, fillId: number, borderId: number, h = "left", wrap = false) =>
    `<xf numFmtId="0" fontId="${font}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="center"${wrap ? ' wrapText="1"' : ""}/></xf>`;
  const set = (h: string) => [
    xf(0, 0, 0, "left"),
    xf(1, 0, 0, "left"),
    xf(2, 0, 0, "left"),
    xf(3, 2, 2, h === "left" ? "left" : h, true),
    xf(0, 0, 1, h),
    xf(0, 3, 1, h),
    xf(4, 4, 1, h),
    xf(5, 5, 1, h),
    xf(6, 6, 1, h),
    xf(2, 7, 1, "left"),
    xf(7, 7, 1, "left"),
    xf(8, 0, 0, "left"),
    xf(0, 8, 1, h, true),
    xf(0, 9, 1, h, true),
    xf(0, 10, 1, h, true),
    xf(7, 11, 1, h),
  ];
  const xfs = [...set("left"), ...set("center"), ...set("right")];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="${fonts.length}">${fonts.join("")}</fonts>
<fills count="${fills.length}">${fills.join("")}</fills>
<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>${border}${headBorder}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;
/** "8,557.00" as a number that Excel can add up. */
const GROUPED = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/;

function sheet(t: XlsxTable) {
  const rowsXml: string[] = [];
  const merges: string[] = [];
  const lastCol = colName(Math.max(t.columns.length, 2) - 1);
  let r = 0;
  const cell = (c: number, row: number, v: string, s: number) => {
    const ref = `${colName(c)}${row}`;
    if (v === "") return `<c r="${ref}" s="${s}"/>`;
    if (t.rowTones && GROUPED.test(v)) return `<c r="${ref}" s="${s}"><v>${v.replace(/,/g, "")}</v></c>`;
    if (NUMERIC.test(v) && v.length < 15) return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
    return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  };
  const line = (v: string, s: number, ht?: number) => {
    r++;
    rowsXml.push(`<row r="${r}"${ht ? ` ht="${ht}" customHeight="1"` : ""}>${cell(0, r, v, s)}</row>`);
    merges.push(`A${r}:${lastCol}${r}`);
  };

  line(t.title, S.title, 22);
  if (t.subtitle) line(t.subtitle, S.subtitle);
  if (t.intro) for (const l of t.intro.split(/\r?\n/).filter(Boolean)) line(l, S.subtitle);
  if (t.summary?.length) {
    r++;
    rowsXml.push(`<row r="${r}"/>`);
    const bands = (t.bands ?? []).map((b) => ({ label: b.label, value: `${b.title} (${b.range}): ${b.items.map((i) => `${i.name} ${i.value}`).join(", ") || "No sites"}` }));
    for (const s of [...t.summary, ...bands]) {
      r++;
      rowsXml.push(`<row r="${r}">${cell(0, r, s.label, S.label)}${cell(1, r, s.value, S.value)}</row>`);
    }
  }
  r++;
  rowsXml.push(`<row r="${r}"/>`);

  r++;
  const headerRow = r;
  rowsXml.push(`<row r="${r}" ht="30" customHeight="1">${t.columns.map((c, i) => cell(i, r, c.header, S.header + ALIGN_OFFSET[c.align ?? "left"])).join("")}</row>`);
  t.rows.forEach((row, ri) => {
    r++;
    const cells = t.columns.map((c, i) => {
      const v = String(row[i] ?? "");
      const rowTone = t.rowTones?.[ri];
      const tone = t.tones?.[v];
      const base = rowTone ? { good: S.rowGood, warn: S.rowWarn, bad: S.rowBad, total: S.rowTotal }[rowTone] : tone ? S[tone] : ri % 2 ? S.cellAlt : S.cell;
      return cell(i, r, v, base + ALIGN_OFFSET[c.align ?? "left"]);
    });
    rowsXml.push(`<row r="${r}">${cells.join("")}</row>`);
  });
  if (t.footer) {
    r++;
    rowsXml.push(`<row r="${r}"/>`);
    line(t.footer, S.note);
  }

  // Column widths from the longest text (header or cell).
  const cols = t.columns
    .map((c, i) => {
      const longest = Math.max(c.header.length * 0.85, ...t.rows.map((row) => String(row[i] ?? "").length));
      const w = Math.min(i === t.columns.length - 1 && t.columns.length > 3 ? 60 : 36, Math.max(i < 2 && t.summary?.length ? 20 : 8, longest + 2));
      return `<col min="${i + 1}" max="${i + 1}" width="${w.toFixed(1)}" customWidth="1"/>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="16"/>
<cols>${cols}</cols>
<sheetData>${rowsXml.join("")}</sheetData>
${t.rows.length ? `<autoFilter ref="A${headerRow}:${colName(t.columns.length - 1)}${headerRow + t.rows.length}"/>` : ""}
<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
}

/** Builds the .xlsx file for a table. */
export function buildXlsx(t: XlsxTable): Uint8Array {
  const name = esc(t.sheetName.replace(/[\\/?*[\]:]/g, " ").slice(0, 31).trim() || "Sheet1");
  return zip([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: "xl/styles.xml", data: styles() },
    { name: "xl/worksheets/sheet1.xml", data: sheet(t) },
  ]);
}
