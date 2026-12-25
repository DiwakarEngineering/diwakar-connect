import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { CircleCheck, FileText, IndianRupee } from "lucide-react-native";
import type { RpcRow } from "@/lib/database.types";
import { fullDateTime, relativeTime } from "@/lib/format";
import { openChat } from "@/lib/open-chat";
import { readCache, reuseRows, writeCache } from "@/lib/session-cache";
import { friendlyError, supabase } from "@/lib/supabase";
import { useSession } from "@/providers/session";
import { usePeopleById } from "@/providers/people";
import { EmptyState, Loading } from "@/components/ui";
import { KIND_LABEL, STATUS_META, money, total } from "@/chat/approvals";
import { colors } from "@/theme";

type Row = RpcRow<"list_my_approvals">;
type Scope = "waiting" | "sent" | "bills" | "all";
const savedKey = (scope: Scope) => `approvals:${scope}`;
const TABS: { id: Scope; label: string }[] = [
  { id: "waiting", label: "Waiting for me" },
  { id: "sent", label: "Sent by me" },
  { id: "bills", label: "Bills" },
  { id: "all", label: "All history" },
];

/** Everything waiting for my approval, what I sent, bills and history (same as the website's Approvals page). */
export default function ApprovalsScreen() {
  const { userId } = useSession();
  const [scope, setScope] = useState<Scope>("waiting");
  const [rows, setRows] = useState<Row[] | null>(() => readCache<Row[]>(savedKey("waiting")) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const shownScope = useRef(scope);
  const load = useCallback(async () => {
    const { data, error: e } = await supabase.rpc("list_my_approvals", { p_scope: scope, p_limit: 300 });
    if (e) {
      setError(
        /function .* does not exist|could not find the function|PGRST202/i.test(`${e.message} ${e.code ?? ""}`)
          ? "Approvals need the latest database update. Ask your administrator to apply it."
          : friendlyError(e, "Couldn't load approvals."),
      );
      return;
    }
    const list = reuseRows(readCache<Row[]>(savedKey(scope)), data ?? [], (r) => r.id);
    writeCache(savedKey(scope), list);
    // Another tab was picked while this one was loading.
    if (shownScope.current !== scope) return;
    setError(null);
    setRows(list);
  }, [scope]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const channel = supabase
      .channel(`my-approvals:${scope}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_requests" }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "approval_approvers" }, () => void load())
      .subscribe();
    return () => {
      clearTimeout(first);
      void supabase.removeChannel(channel);
    };
  }, [load, scope]);

  const people = usePeopleById(useMemo(() => (rows ?? []).flatMap((r) => [r.requester_id, ...r.approver_ids]), [rows]));
  const nameOf = (id: string | null) => (id === userId ? "You" : (id && people.get(id)?.display_name) || "Former employee");

  return (
    <View style={{ flex: 1, backgroundColor: colors.white }}>
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.tabs}>
          {TABS.map((t) => (
            <Pressable
              key={t.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: scope === t.id }}
              onPress={() => {
                shownScope.current = t.id;
                setRows(readCache<Row[]>(savedKey(t.id)) ?? null);
                setScope(t.id);
              }}
              style={[st.tab, scope === t.id && st.tabOn]}
            >
              <Text style={[st.tabText, scope === t.id && { color: colors.white }]}>{t.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      {error ? (
        <EmptyState title="Couldn't load approvals" description={error} />
      ) : rows === null ? (
        <Loading />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
              tintColor={colors.brand600}
            />
          }
          contentContainerStyle={rows.length === 0 ? { flexGrow: 1 } : undefined}
          ItemSeparatorComponent={() => <View style={st.sep} />}
          ListEmptyComponent={
            <EmptyState
              icon={<CircleCheck size={24} color={colors.brand600} />}
              title={scope === "waiting" ? "Nothing waiting for you" : "Nothing here yet"}
              description={scope === "waiting" ? "Requests that need your approval appear here." : "In any chat, tap the paperclip, then Request approval or Share a bill."}
            />
          }
          renderItem={({ item: r }) => {
            const meta = STATUS_META[r.status];
            const Icon = r.kind === "bill" ? IndianRupee : r.kind === "document" ? FileText : CircleCheck;
            const sum = total(r);
            const waitingForMe = r.status === "pending" && r.my_decision === "pending";
            return (
              <Pressable accessibilityRole="button" onPress={() => openChat(r.conversation_id)} style={({ pressed }) => [st.row, pressed && { backgroundColor: colors.canvas }]}>
                <View style={[st.icon, { backgroundColor: meta.icon }]}>
                  <Icon size={17} color={colors.white} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={st.title} numberOfLines={1}>{r.title}</Text>
                  <Text style={st.sub} numberOfLines={1}>
                    {nameOf(r.requester_id)} · {KIND_LABEL[r.kind]}
                    {r.vendor ? ` · ${r.vendor}` : ""}
                    {r.due_at && r.status === "pending" ? ` · needed by ${fullDateTime(r.due_at)}` : ` · ${relativeTime(r.created_at)}`}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end", gap: 3 }}>
                  {sum !== null ? <Text style={st.amount}>{money(sum)}</Text> : null}
                  <View style={[st.chip, { backgroundColor: waitingForMe ? colors.brand600 : meta.bg }]}>
                    <Text style={[st.chipText, { color: waitingForMe ? colors.white : meta.fg }]}>{waitingForMe ? "Your turn" : meta.label}</Text>
                  </View>
                </View>
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

const st = StyleSheet.create({
  tabs: { gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  tab: { paddingHorizontal: 14, height: 36, borderRadius: 18, backgroundColor: colors.ink100, alignItems: "center", justifyContent: "center" },
  tabOn: { backgroundColor: colors.brand600 },
  tabText: { fontSize: 14, fontWeight: "700", color: colors.ink700 },
  sep: { height: 1, backgroundColor: colors.line, marginLeft: 66 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  icon: { width: 38, height: 38, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  sub: { fontSize: 12, color: colors.ink500, marginTop: 2 },
  amount: { fontSize: 14, fontWeight: "800", color: colors.ink900, fontVariant: ["tabular-nums"] },
  chip: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  chipText: { fontSize: 11, fontWeight: "800" },
});
