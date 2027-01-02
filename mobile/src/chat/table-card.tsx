import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Camera, ExternalLink, FileSpreadsheet, FileText, Table2, type LucideIcon } from "lucide-react-native";
import { reuseRows, useCachedState } from "@/lib/session-cache";
import { shareExcel, sharePdf, sharePicture } from "@/lib/share-file";
import { supabase } from "@/lib/supabase";
import { buildXlsx } from "@/lib/xlsx";
import { colors } from "@/theme";
import { BAND_TEXT, PICTURE_ROWS, ROW_TONE, TablePicture, exportName, reportHtml } from "./table-export";

export type TableCard = {
  type: "table";
  title: string;
  subtitle?: string;
  summary?: { label: string; value: string }[];
  columns: { header: string; align?: "left" | "right" | "center"; bold?: boolean }[];
  rows: string[][];
  /** "report": coloured rows under a dark header, every row shown (the all-sites daily report). */
  style?: "report";
  rowTones?: ("good" | "warn" | "bad" | "total" | null)[];
  /** Rows grouped by how they did, listed above the table (the all-sites daily report). */
  bands?: { tone: "good" | "warn" | "bad"; label: string; title: string; range: string; items: { name: string; value: string }[] }[];
  /** Cells to check, as [row, column] from 0. */
  flags?: [number, number][];
  tones?: Record<string, "good" | "warn" | "bad">;
  footer?: string;
  link?: { label: string; url: string };
};
export type MessageCard = {
  message_id: string;
  source: string;
  payload: TableCard;
};

const NO_CARDS: MessageCard[] = [];

/** Table cards posted into a conversation by other apps (incoming webhooks), live. */
export function useMessageCards(conversationId: string) {
  const [items, setItems] = useCachedState<MessageCard[]>(`conv-cards:${conversationId}`, NO_CARDS);
  /** Goes up after every load, so form entries are asked for once the cards are known. */
  const [version, setVersion] = useState(0);
  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("message_cards")
      .select("message_id, source, payload")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(200);
    // Before the webhooks database update is applied the table doesn't exist: plain messages.
    if (error) return setVersion((v) => v + 1);
    const tables = (data ?? []).filter(
      (c) => (c.payload as { type?: string } | null)?.type === "table",
    ) as unknown as MessageCard[];
    setItems((prev) => reuseRows(prev, tables, (c) => c.message_id));
    setVersion((v) => v + 1);
  }, [conversationId, setItems]);
  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const channel = supabase
      .channel(`cards:${conversationId}`)
      .on(
        "postgres_changes",
        {
          // INSERT for new cards, UPDATE when an app refreshes its card in place (e.g. the daily report).
          event: "*",
          schema: "public",
          table: "message_cards",
          filter: `conversation_id=eq.${conversationId}`,
        },
        () => void load(),
      )
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [conversationId, load]);
  const byMessage = useMemo(
    () => new Map(items.map((c) => [c.message_id, c])),
    [items],
  );
  return { byMessage, version };
}

const TONE = {
  good: { bg: "#ECFBF1", fg: "#166534" },
  warn: { bg: "#FFF8E6", fg: "#92400E" },
  bad: { bg: "#FEF1F1", fg: "#9F1F1F" },
} as const;
const PREVIEW = 10;

/** The table as a card in the chat, laid out like the sheet: scroll sideways for more columns. */
export function TableCardView({
  card,
  source,
  intro,
}: {
  card: TableCard;
  source: string;
  intro?: string;
}) {
  const { width } = useWindowDimensions();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"snapshot" | "excel" | "pdf" | null>(null);
  const picture = useRef<ComponentRef<typeof View>>(null);
  const report = card.style === "report";
  const flagged = useMemo(() => new Set((card.flags ?? []).map(([r, c]) => `${r}:${c}`)), [card]);
  const rows = all || report ? card.rows : card.rows.slice(0, PREVIEW);
  // Column widths from the longest text (header or cell), within limits.
  const widths = useMemo(
    () =>
      card.columns.map((c, i) => {
        const longest = Math.max(
          // The report's headers wrap onto two lines.
          card.style === "report" ? Math.max(...c.header.split(" ").map((w) => w.length)) + 1 : c.header.length,
          ...card.rows.map((r) => String(r[i] ?? "").length),
        );
        const last = i === card.columns.length - 1 && card.columns.length > 3;
        return Math.min(last ? 240 : 170, Math.max(56, longest * 7 + 18));
      }),
    [card],
  );
  const align = (i: number) => card.columns[i]?.align ?? "left";

  // The note the app sent with the table (e.g. "Dear Team, please find below..."); not when it only repeats the title.
  const introText = intro?.trim();
  const showIntro =
    !!introText &&
    introText !== card.title &&
    introText !== [card.title, card.subtitle].filter(Boolean).join(" · ");

  /** Makes the file and opens the phone's Share menu with it. */
  async function send(kind: "snapshot" | "excel" | "pdf") {
    setBusy(kind);
    try {
      // The button shows that it is working, and the picture is laid out, before the work starts.
      await new Promise((done) => setTimeout(done, kind === "snapshot" ? 400 : 50));
      if (kind === "snapshot") await sharePicture(picture, exportName(card, "png"));
      else if (kind === "pdf") {
        const page = reportHtml(card, source);
        await sharePdf(page.html, page.width, page.height, exportName(card, "pdf"));
      } else {
        const footer = [card.footer, `System-generated report from ${source}, shared in Diwakar Connect.`].filter(Boolean).join(" · ");
        await shareExcel(buildXlsx({ sheetName: card.title, ...card, intro: showIntro ? introText : undefined, footer }), exportName(card, "xlsx"));
      }
    } catch (e) {
      Alert.alert("Couldn't make the file", e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={{ gap: 6 }}>
      {showIntro ? (
        <Text style={st.intro} selectable>
          {introText}
        </Text>
      ) : null}
      <View style={[st.card, { width: Math.min(width - 80, 520) }]}>
        <View style={st.head}>
          <View style={st.icon}>
            <Table2 size={16} color={colors.white} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={st.kicker}>{source.toUpperCase()}</Text>
            <Text style={st.title}>{card.title}</Text>
            {card.subtitle ? (
              <Text style={st.subtitle}>{card.subtitle}</Text>
            ) : null}
          </View>
        </View>
        {card.bands ? (
          <View style={st.bands}>
            <Text style={st.facts}>
              {card.summary?.map((s) => (s.label === "Sites" ? `${s.value} sites` : `${s.label} ${s.value}`)).join("  |  ")}
            </Text>
            {card.bands.map((b) => (
              <View key={b.label} style={[st.band, { backgroundColor: ROW_TONE[b.tone] }]}>
                <View style={st.bandRow}>
                  <Text style={[st.bandHead, { color: BAND_TEXT[b.tone] }]}>{`${b.label} / ${b.title}  ${b.range}`}</Text>
                  <Text style={[st.bandHead, { flex: 0, color: BAND_TEXT[b.tone] }]}>{String(b.items.length).padStart(2, "0")}</Text>
                </View>
                {b.items.length === 0 ? <Text style={st.bandItem}>No sites</Text> : null}
                {b.items.map((s) => (
                  <View key={s.name} style={st.bandRow}>
                    <Text style={st.bandItem} numberOfLines={1}>{s.name}</Text>
                    <Text style={[st.bandHead, { flex: 0, color: BAND_TEXT[b.tone] }]}>{s.value}</Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        ) : card.summary?.length ? (
          <View style={st.summary}>
            {card.summary.map((s) => (
              <View key={s.label} style={st.stat}>
                <Text style={st.statLabel} numberOfLines={1}>
                  {s.label}
                </Text>
                <Text style={st.statValue} numberOfLines={1}>
                  {s.value}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          nestedScrollEnabled
        >
          <View>
            <View style={st.row}>
              {card.columns.map((c, i) => (
                <Text
                  key={i}
                  style={[st.th, { width: widths[i], textAlign: align(i) }, report && st.reportTh]}
                  numberOfLines={report ? 3 : 1}
                >
                  {c.header}
                </Text>
              ))}
            </View>
            {rows.map((r, ri) => (
              <View
                key={ri}
                style={[
                  st.row,
                  { backgroundColor: card.rowTones?.[ri] ? ROW_TONE[card.rowTones[ri]] : ri % 2 ? colors.canvas : colors.white },
                ]}
              >
                {card.columns.map((_, ci) => {
                  const v = String(r[ci] ?? "");
                  // In a coloured row the row says it already.
                  const rowTone = card.rowTones?.[ri];
                  const tone = rowTone ? undefined : card.tones?.[v];
                  return (
                    <View
                      key={ci}
                      style={[
                        st.td,
                        {
                          width: widths[ci],
                          alignItems:
                            align(ci) === "right"
                              ? "flex-end"
                              : align(ci) === "center"
                                ? "center"
                                : "flex-start",
                        },
                      ]}
                    >
                      {tone ? (
                        <Text
                          style={[
                            st.pill,
                            {
                              backgroundColor: TONE[tone].bg,
                              color: TONE[tone].fg,
                            },
                          ]}
                        >
                          {v}
                        </Text>
                      ) : (
                        <Text
                          style={[st.cell, (rowTone === "total" || card.columns[ci]?.bold) && { fontWeight: "700" }, flagged.has(`${ri}:${ci}`) && { color: "#B93A05" }]}
                          numberOfLines={report ? undefined : 2}
                        >
                          {v}
                        </Text>
                      )}
                    </View>
                  );
                })}
              </View>
            ))}
          </View>
        </ScrollView>
        <View style={st.foot}>
          <Text style={st.footText}>
            {report && card.footer
              ? card.footer
              : `${card.rows.length} ${card.rows.length === 1 ? "row" : "rows"} · scroll sideways for all columns`}
          </Text>
          {card.rows.length > PREVIEW && !report ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setAll((v) => !v)}
              hitSlop={8}
            >
              <Text style={st.footBtn}>
                {all ? "Show fewer" : `Show all ${card.rows.length}`}
              </Text>
            </Pressable>
          ) : null}
        </View>
        <View style={st.actions}>
          {card.rows.length <= PICTURE_ROWS ? <Action icon={Camera} label={busy === "snapshot" ? "Saving..." : "Snapshot"} disabled={busy !== null} onPress={() => void send("snapshot")} /> : null}
          <Action icon={FileSpreadsheet} label={busy === "excel" ? "Preparing..." : "Excel"} disabled={busy !== null} onPress={() => void send("excel")} />
          {card.bands ? <Action icon={FileText} label={busy === "pdf" ? "Preparing..." : "PDF"} disabled={busy !== null} onPress={() => void send("pdf")} /> : null}
          {card.link ? <Action icon={ExternalLink} label={card.link.label} role="link" onPress={() => void Linking.openURL(card.link!.url)} /> : null}
        </View>
      </View>
      {busy === "snapshot" ? <TablePicture ref={picture} card={card} source={source} /> : null}
    </View>
  );
}

function Action({ icon: Icon, label, onPress, disabled, role = "button" }: { icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean; role?: "button" | "link" }) {
  return (
    <Pressable accessibilityRole={role} disabled={disabled} onPress={onPress} hitSlop={4} style={[st.link, disabled && { opacity: 0.5 }]}>
      <Icon size={14} color={colors.brand700} />
      <Text style={st.linkText}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  intro: { fontSize: 15, lineHeight: 21, color: colors.ink900, maxWidth: 520 },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 10,
    backgroundColor: colors.brand50,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  icon: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: colors.brand600,
    alignItems: "center",
    justifyContent: "center",
  },
  kicker: {
    fontSize: 10,
    fontWeight: "700",
    color: colors.brand700,
    letterSpacing: 0.4,
  },
  title: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  subtitle: { fontSize: 12, color: colors.ink600 },
  summary: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    padding: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  bands: { gap: 6, padding: 8 },
  facts: { fontSize: 12, color: "#153747" },
  band: { paddingHorizontal: 9, paddingVertical: 7, gap: 2 },
  bandRow: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  bandHead: { flex: 1, fontSize: 12, fontWeight: "700" },
  bandItem: { flex: 1, fontSize: 12, color: "#153747" },
  stat: {
    flexBasis: "48%",
    flexGrow: 1,
    backgroundColor: colors.canvas,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  statLabel: { fontSize: 11, color: colors.ink500 },
  statValue: { fontSize: 14, fontWeight: "700", color: colors.ink900 },
  row: { flexDirection: "row" },
  th: {
    backgroundColor: colors.brand600,
    color: colors.white,
    fontSize: 11,
    fontWeight: "700",
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRightWidth: 1,
    borderRightColor: colors.brand700,
  },
  reportTh: { backgroundColor: "#153747", borderRightColor: "#153747", textAlignVertical: "center" },
  td: {
    paddingHorizontal: 6,
    paddingVertical: 5,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.line,
    justifyContent: "center",
  },
  cell: { fontSize: 12, color: colors.ink800 },
  pill: {
    fontSize: 11,
    fontWeight: "700",
    borderRadius: 9,
    paddingHorizontal: 7,
    paddingVertical: 1,
    overflow: "hidden",
  },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  footText: { flex: 1, fontSize: 11, color: colors.ink500 },
  footBtn: { fontSize: 12, fontWeight: "700", color: colors.brand700 },
  actions: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 4, borderTopWidth: 1, borderTopColor: colors.line },
  link: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 10,
  },
  linkText: { fontSize: 13, fontWeight: "600", color: colors.brand700 },
});
