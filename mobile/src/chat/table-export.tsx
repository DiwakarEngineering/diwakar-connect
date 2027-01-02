import type { ComponentRef, Ref } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme";
import type { TableCard } from "./table-card";

/**
 * A table card as one picture (every row and column) and, for the sites' daily
 * report, as a PDF page. Same layout as the website's Snapshot and PDF.
 */
const NAVY = "#153747";
export const ROW_TONE = { good: "#DCF5E7", warn: "#FFF5C9", bad: "#FFE3E2", total: "#D2EFE9" } as const;
export const BAND_TEXT = { good: "#12613E", warn: "#755500", bad: "#972E35" } as const;
/** More rows than this don't fit in one picture on every phone; Excel takes them all. */
export const PICTURE_ROWS = 150;

export const exportName = (card: TableCard, ext: string) =>
  `${[card.title, card.subtitle?.split("·")[0]].filter(Boolean).join(" ").replace(/[^\w]+/g, "-").replace(/^-+|-+$/g, "") || "table"}.${ext}`;
const fact = (s: { label: string; value: string }) => (s.label === "Sites" ? `${s.value} sites` : `${s.label} ${s.value}`);
const longestLine = (text: string) => Math.max(0, ...text.split("\n").map((l) => l.length));

/** Column widths for the picture: the longest line of each column, with the last one (remarks) wrapping. */
function pictureWidths(card: TableCard) {
  const last = card.columns.length - 1;
  return card.columns.map((c, i) => {
    const words = Math.max(...c.header.split(" ").map((w) => w.length)) * 7.6;
    const cells = Math.max(0, ...card.rows.map((r) => longestLine(String(r[i] ?? "")))) * 7;
    return Math.min(i === last && last > 2 ? 320 : 220, Math.max(52, words, cells, c.header.length * 4) + 18);
  });
}

/** Drawn out of sight while the picture is taken. */
export function TablePicture({ card, source, ref }: { card: TableCard; source: string; ref: Ref<ComponentRef<typeof View>> }) {
  const report = card.style === "report";
  const widths = pictureWidths(card);
  const width = Math.max(560, widths.reduce((s, w) => s + w, 0));
  const spare = (width - widths.reduce((s, w) => s + w, 0)) / widths.length;
  const flagged = new Set((card.flags ?? []).map(([r, c]) => `${r}:${c}`));
  return (
    <View style={st.away} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View ref={ref} collapsable={false} testID="table-picture" style={[st.page, { width: width + 32 }]}>
        {card.bands ? (
          <>
            <View style={st.reportHead}>
              <Text allowFontScaling={false} style={st.reportTitle}>{card.title}</Text>
              <Text allowFontScaling={false} style={st.reportDate}>{card.subtitle}</Text>
            </View>
            <Text allowFontScaling={false} style={st.facts}>{card.summary?.map(fact).join("     |     ")}</Text>
            <View style={st.bands}>
              {card.bands.map((b) => (
                <View key={b.label} style={[st.band, { backgroundColor: ROW_TONE[b.tone] }]}>
                  <View style={st.bandRow}>
                    <Text allowFontScaling={false} style={[st.bandHead, { color: BAND_TEXT[b.tone] }]}>{`${b.label} / ${b.title}   ${b.range}`}</Text>
                    <Text allowFontScaling={false} style={[st.bandHead, { color: BAND_TEXT[b.tone] }]}>{String(b.items.length).padStart(2, "0")}</Text>
                  </View>
                  {b.items.length === 0 ? <Text allowFontScaling={false} style={st.bandItem}>No sites</Text> : null}
                  {b.items.map((s) => (
                    <View key={s.name} style={st.bandRow}>
                      <Text allowFontScaling={false} style={st.bandItem}>{s.name}</Text>
                      <Text allowFontScaling={false} style={[st.bandHead, { color: BAND_TEXT[b.tone] }]}>{s.value}</Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </>
        ) : (
          <>
            <Text allowFontScaling={false} style={st.title}>{card.title}</Text>
            {card.subtitle ? <Text allowFontScaling={false} style={st.subtitle}>{card.subtitle}</Text> : null}
            {card.summary?.length ? (
              <View style={st.bands}>
                {card.summary.map((s) => (
                  <View key={s.label} style={st.stat}>
                    <Text allowFontScaling={false} style={st.statLabel}>{s.label}</Text>
                    <Text allowFontScaling={false} style={st.statValue}>{s.value}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}
        <View style={st.row}>
          {card.columns.map((c, i) => (
            <View key={i} style={[st.th, { width: widths[i]! + spare }, report && { backgroundColor: NAVY, borderColor: NAVY }]}>
              <Text allowFontScaling={false} style={[st.thText, { textAlign: c.align ?? "left" }]}>{c.header}</Text>
            </View>
          ))}
        </View>
        {card.rows.map((r, ri) => {
          const rowTone = card.rowTones?.[ri];
          return (
            <View key={ri} style={[st.row, { backgroundColor: rowTone ? ROW_TONE[rowTone] : ri % 2 ? colors.canvas : colors.white }]}>
              {card.columns.map((c, ci) => {
                const v = String(r[ci] ?? "");
                const tone = rowTone ? undefined : card.tones?.[v];
                return (
                  <View key={ci} style={[st.td, { width: widths[ci]! + spare }, report && st.reportTd]}>
                    <Text
                      allowFontScaling={false}
                      style={[
                        st.cell,
                        { textAlign: c.align ?? "left" },
                        report && { color: NAVY },
                        (rowTone === "total" || c.bold || tone) && { fontWeight: "700" },
                        tone && { color: BAND_TEXT[tone] },
                        flagged.has(`${ri}:${ci}`) && { color: "#B94313" },
                      ]}
                    >
                      {v}
                    </Text>
                  </View>
                );
              })}
            </View>
          );
        })}
        <Text allowFontScaling={false} style={st.note}>{[card.footer, `${source}, shared in Diwakar Connect`].filter(Boolean).join("\n")}</Text>
      </View>
    </View>
  );
}

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!).replace(/\n/g, "<br>");

const PAGE_W = 1080;
/** About how many lines a text takes in the remarks column of the page. */
const remarkLines = (text: string) => Math.ceil(text.length / 48);

/** The sites' daily report as one page. Sizes are in points, as the page's width and height are. */
export function reportHtml(card: TableCard, source: string): { html: string; width: number; height: number } {
  const last = card.columns.length - 1;
  const bands = card.bands ?? [];
  const flagged = new Set((card.flags ?? []).map(([r, c]) => `${r}:${c}`));
  const rowHeight = (r: string[]) => 15 + 12 * Math.max(1.6, remarkLines(String(r[last] ?? "")), ...r.slice(0, last).map((v) => String(v ?? "").split("\n").length));
  const height = Math.ceil(210 + 15 * Math.max(1, ...bands.map((b) => b.items.length)) + 36 + card.rows.reduce((s, r) => s + rowHeight(r), 0) + 50);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page{size:${PAGE_W}pt ${height}pt;margin:0}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;padding:18pt 24pt;width:${PAGE_W}pt;color:${NAVY};font-family:Helvetica,Arial,Roboto,"Noto Sans Devanagari",sans-serif;font-size:9pt}
.head{display:flex;justify-content:space-between;align-items:baseline}h1{font-size:22pt;margin:0}.date{font-size:16pt;font-weight:bold}
.facts{font-size:12pt;margin:10pt 0 12pt;white-space:pre-wrap}.bands{display:flex;gap:6pt;margin-bottom:12pt}.band{flex:1;padding:10pt;font-size:10pt}
.band div{display:flex;justify-content:space-between;line-height:15pt}.band b:first-child{white-space:pre}
table{width:100%;border-collapse:collapse}th{background:${NAVY};color:#fff;font-size:9pt;padding:8pt 4pt}
td{padding:6pt 4pt;line-height:12pt;white-space:nowrap;border-top:1pt solid #fff;height:33pt}td:last-child{white-space:normal;width:262pt;font-size:8.4pt}tr{page-break-inside:avoid}
.note{font-size:10pt;margin:12pt 0}.source{background:#EFF6F8;color:#18776B;font-weight:bold;padding:8pt}
</style></head><body>
<div class="head"><h1>${esc(card.title)}</h1><span class="date">${esc(card.subtitle)}</span></div>
<div class="facts">${esc((card.summary ?? []).map(fact).join("      |      "))}</div>
<div class="bands">${bands
    .map(
      (b) =>
        `<div class="band" style="display:block;background:${ROW_TONE[b.tone]}"><div style="color:${BAND_TEXT[b.tone]}"><b>${esc(`${b.label} / ${b.title}   ${b.range}`)}</b><b>${String(b.items.length).padStart(2, "0")}</b></div>${
          b.items.map((s) => `<div><span>${esc(s.name)}</span><b style="color:${BAND_TEXT[b.tone]}">${esc(s.value)}</b></div>`).join("") || "<div>No sites</div>"
        }</div>`,
    )
    .join("")}</div>
<table><thead><tr>${card.columns.map((c) => `<th style="text-align:${c.align ?? "left"}">${esc(c.header)}</th>`).join("")}</tr></thead><tbody>${card.rows
    .map((r, ri) => {
      const tone = card.rowTones?.[ri];
      return `<tr style="background:${tone ? ROW_TONE[tone] : "#F4F6F8"}">${card.columns
        .map(
          (c, ci) =>
            `<td style="text-align:${c.align ?? "left"}${c.bold || tone === "total" ? ";font-weight:bold" : ""}${flagged.has(`${ri}:${ci}`) ? ";color:#B94313" : ""}">${esc(r[ci])}</td>`,
        )
        .join("")}</tr>`;
    })
    .join("")}</tbody></table>
${card.footer ? `<div class="note">${esc(card.footer)}</div>` : ""}<div class="source">Source: ${esc(source)}, shared in Diwakar Connect</div>
</body></html>`;
  return { html, width: PAGE_W, height };
}

const st = StyleSheet.create({
  away: { position: "absolute", left: -20000, top: 0 },
  page: { backgroundColor: colors.white, padding: 16 },
  reportHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 16 },
  reportTitle: { flexShrink: 1, fontSize: 24, fontWeight: "700", color: NAVY },
  reportDate: { fontSize: 17, fontWeight: "700", color: NAVY },
  facts: { fontSize: 14, color: NAVY, marginVertical: 10 },
  bands: { flexDirection: "row", gap: 6, marginBottom: 12 },
  band: { flex: 1, padding: 10, gap: 3 },
  bandRow: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  bandHead: { fontSize: 12, fontWeight: "700" },
  bandItem: { flexShrink: 1, fontSize: 12, color: NAVY },
  title: { fontSize: 20, fontWeight: "700", color: colors.brand700, textAlign: "center" },
  subtitle: { fontSize: 14, fontWeight: "700", color: colors.ink900, textAlign: "center", marginTop: 4, marginBottom: 12 },
  stat: { flex: 1, backgroundColor: colors.brand50, paddingHorizontal: 10, paddingVertical: 7 },
  statLabel: { fontSize: 11, color: colors.ink500 },
  statValue: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  row: { flexDirection: "row" },
  th: { backgroundColor: colors.brand600, borderRightWidth: 1, borderColor: colors.brand700, paddingHorizontal: 6, paddingVertical: 8, justifyContent: "center" },
  thText: { fontSize: 12, fontWeight: "700", color: colors.white },
  td: { paddingHorizontal: 6, paddingVertical: 6, borderRightWidth: 1, borderBottomWidth: 1, borderColor: colors.line, justifyContent: "center" },
  reportTd: { borderRightWidth: 0, borderColor: colors.white, paddingVertical: 9 },
  cell: { fontSize: 12, color: colors.ink800 },
  note: { fontSize: 11, color: colors.ink500, marginTop: 10 },
});
