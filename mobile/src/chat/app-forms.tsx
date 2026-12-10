import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronDown, ClipboardList, Info, Plus, TriangleAlert, X } from "lucide-react-native";
import { config } from "@/lib/config";
import { supabase } from "@/lib/supabase";
import { Button, IconButton } from "@/components/ui";
import { colors } from "@/theme";
import {
  checkValues,
  formatNumber,
  initialValues,
  isInput,
  isVisible,
  localDate,
  normalizeTime,
  sumOf,
  valuesToSend,
  type ChannelForm,
  type FormDefinition,
  type FormField,
  type FormValue,
  type FormValues,
  type InputField,
  type TimeRange,
} from "./app-forms-logic";

export type { ChannelForm } from "./app-forms-logic";

/** The forms a channel offers (e.g. "Daily generation" from Diwakar Suite). Empty outside channels. */
export function useChannelForms(conversationId: string, isChannel: boolean) {
  const [forms, setForms] = useState<ChannelForm[]>([]);
  const reload = useCallback(async () => {
    if (!isChannel) return;
    const { data, error } = await supabase.rpc("list_app_forms", { p_conversation_id: conversationId });
    // Before the forms database update is applied the function doesn't exist: no forms.
    if (error) return setForms([]);
    setForms((data ?? []).map((f) => ({ id: f.id, name: f.name, description: f.description })));
  }, [conversationId, isChannel]);
  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);
  return { forms, reload };
}

class FormApiError extends Error {
  constructor(
    message: string,
    public fieldErrors: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** Calls the website's form API as the signed-in member. */
async function formApi<T>(path: string, values: FormValues): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new FormApiError("Your session has expired. Please sign in again.");
  let res: Response;
  try {
    res = await fetch(`${config.siteUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ values }),
    });
  } catch {
    throw new FormApiError("Can't reach the server. Check your connection and try again.");
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: { message?: string }; message?: string; errors?: Record<string, string> }) | null;
  if (res.status === 422 && json) throw new FormApiError(json.message ?? "Please check the highlighted answers.", json.errors ?? {});
  if (!res.ok || !json) throw new FormApiError(json?.error?.message ?? `Request failed (${res.status}).`);
  return json;
}

/** The channel's forms, one tap away above the messages. */
export function FormsBar({ forms, onOpen }: { forms: ChannelForm[]; onOpen: (form: ChannelForm) => void }) {
  if (forms.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.bar} contentContainerStyle={st.barContent}>
      <ClipboardList size={16} color={colors.brand700} />
      {forms.map((f) => (
        <Pressable key={f.id} accessibilityRole="button" accessibilityLabel={`Fill ${f.name}`} onPress={() => onOpen(f)} style={({ pressed }) => [st.barChip, pressed && { backgroundColor: colors.brand50 }]}>
          <Text style={st.barChipText}>Fill {f.name}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** Fills a channel form (e.g. the Diwakar Suite daily generation form); the result is posted in the channel. */
export function AppFormSheet({ form, onClose }: { form: ChannelForm | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const [def, setDef] = useState<FormDefinition | null>(null);
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const loaded = useRef<FormValues>({});

  const load = useCallback(
    async (current: FormValues, base: FormDefinition | null) => {
      if (!form) return;
      const n = ++request.current;
      if (base) setRefreshing(true);
      try {
        const res = await formApi<{ form: FormDefinition }>(`/api/forms/${form.id}/open`, base ? valuesToSend(base, current) : {});
        if (n !== request.current) return;
        const start = initialValues(res.form, current);
        loaded.current = start;
        setDef(res.form);
        setValues(start);
        setLoadError(null);
      } catch (e) {
        if (n !== request.current) return;
        if (base) setMessage(e instanceof Error ? e.message : "Couldn't update the form.");
        else setLoadError(e instanceof Error ? e.message : "Couldn't open the form.");
      } finally {
        if (n === request.current) setRefreshing(false);
      }
    },
    [form],
  );

  useEffect(() => {
    if (!form) return;
    const t = setTimeout(() => {
      setDef(null);
      setValues({});
      setErrors({});
      setMessage(null);
      setLoadError(null);
      void load({}, null);
    }, 0);
    return () => clearTimeout(t);
  }, [form, load]);

  function change(field: InputField, value: FormValue, refreshNow: boolean) {
    const next = { ...values, [field.id]: value };
    setValues(next);
    if (field.refresh && refreshNow && def && JSON.stringify(loaded.current[field.id] ?? "") !== JSON.stringify(value ?? "")) void load(next, def);
    setErrors((cur) => {
      if (!cur[field.id]) return cur;
      const { [field.id]: _, ...rest } = cur;
      return rest;
    });
  }

  async function submit() {
    if (!form || !def) return;
    setMessage(null);
    const found = checkValues(def, values);
    setErrors(found);
    if (Object.keys(found).length) return setMessage("Please fill the highlighted answers.");
    setBusy(true);
    try {
      const res = await formApi<{ ok: true; message: string | null }>(`/api/forms/${form.id}/submit`, valuesToSend(def, values));
      onClose();
      if (res.message) Alert.alert(form.name, res.message);
    } catch (e) {
      if (e instanceof FormApiError) {
        setErrors(e.fieldErrors);
        setMessage(e.message);
      } else setMessage("Couldn't send the form. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={form !== null} animationType="slide" onRequestClose={() => {
        if (!busy) onClose();
      }} presentationStyle="pageSheet">
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.white }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={[st.sheetHead, { paddingTop: Platform.OS === "android" ? Math.max(insets.top, 12) : 12 }]}>
          <IconButton label="Cancel" onPress={onClose} disabled={busy}>
            <X size={22} color={colors.ink600} />
          </IconButton>
          <Text style={st.sheetTitle} numberOfLines={1}>
            {def?.title ?? form?.name ?? "Form"}
          </Text>
          <View style={{ width: 44, alignItems: "center" }}>{refreshing ? <ActivityIndicator color={colors.brand600} /> : null}</View>
        </View>
        {loadError ? (
          <View style={{ padding: 16, gap: 12 }}>
            <Text style={st.error}>{loadError}</Text>
            <Button title="Try again" variant="secondary" onPress={() => void load({}, null)} />
          </View>
        ) : !def ? (
          <View style={st.center}>
            <ActivityIndicator color={colors.brand600} />
            <Text style={st.muted}>Opening the form...</Text>
          </View>
        ) : (
          <>
            <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
              {def.description ? <Text style={st.muted}>{def.description}</Text> : null}
              {def.notice ? (
                <View style={[st.notice, def.notice.tone === "warn" ? st.noticeWarn : null]}>
                  {def.notice.tone === "warn" ? <TriangleAlert size={16} color={colors.warning600} /> : <Info size={16} color={colors.brand700} />}
                  <Text style={[st.noticeText, def.notice.tone === "warn" ? { color: colors.warning600 } : null]}>{def.notice.text}</Text>
                </View>
              ) : null}
              {message ? <Text style={st.error}>{message}</Text> : null}
              <View style={[st.grid, refreshing && { opacity: 0.6 }]} pointerEvents={refreshing ? "none" : "auto"}>
                {def.fields.map((f, i) =>
                  isVisible(f, values) ? <FieldView key={(f.id ?? "") + i} field={f} values={values} error={isInput(f) ? errors[f.id] : undefined} onChange={change} /> : null,
                )}
              </View>
            </ScrollView>
            <View style={[st.foot, { paddingBottom: Math.max(insets.bottom, 16) }]}>
              <Button title={def.submitLabel ?? "Send"} onPress={() => void submit()} loading={busy} disabled={refreshing} />
            </View>
          </>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Label({ field, text }: { field: { required?: boolean; help?: string }; text: string }) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={st.label}>
        {text}
        {field.required ? <Text style={{ color: colors.danger600 }}> *</Text> : null}
      </Text>
      {field.help ? <Text style={st.help}>{field.help}</Text> : null}
    </View>
  );
}

function FieldView({ field: f, values, error, onChange }: { field: FormField; values: FormValues; error?: string; onChange: (field: InputField, value: FormValue, refreshNow: boolean) => void }) {
  const [open, setOpen] = useState(false);

  if (f.type === "section") {
    return (
      <View style={[st.full, st.section]}>
        <Text style={st.sectionTitle}>{f.label}</Text>
        {f.help ? <Text style={st.help}>{f.help}</Text> : null}
      </View>
    );
  }
  if (f.type === "sum") {
    return (
      <View style={[st.full, st.sum]}>
        <Text style={st.sumLabel}>{f.label}</Text>
        <Text style={st.sumValue}>
          {formatNumber(sumOf(f, values), f.decimals ?? 2)}
          {f.unit ? <Text style={st.sumUnit}> {f.unit}</Text> : null}
        </Text>
      </View>
    );
  }

  const v = values[f.id];
  const text = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
  // Phones: two small boxes per row (inverter readings), everything else full width.
  const width = (f.width ?? (f.type === "number" || f.type === "time" ? "quarter" : "full")) === "quarter" ? st.half : st.full;
  const label = f.type === "number" && f.unit ? `${f.label} (${f.unit})` : f.label;
  const errorText = error ? <Text style={st.fieldError}>{error}</Text> : null;

  if (f.type === "choice") {
    return (
      <View style={[st.full, { gap: 8 }]}>
        <Label field={f} text={f.label} />
        <View style={st.chips} accessibilityRole="radiogroup">
          {f.options.map((o) => (
            <Pressable
              key={o.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: text === o.value }}
              onPress={() => onChange(f, text === o.value && !f.required ? "" : o.value, true)}
              style={[st.chip, text === o.value && st.chipOn]}
            >
              <Text style={[st.chipText, text === o.value && { color: colors.brand800 }]}>{o.label}</Text>
            </Pressable>
          ))}
        </View>
        {errorText}
      </View>
    );
  }

  if (f.type === "select") {
    const chosen = f.options.find((o) => o.value === text);
    return (
      <View style={[st.full, { gap: 6 }]}>
        <Label field={f} text={f.label} />
        <Pressable accessibilityRole="button" accessibilityLabel={`${f.label}: ${chosen?.label ?? "not chosen"}`} onPress={() => setOpen((o) => !o)} style={[st.input, st.select, error ? st.inputError : null]}>
          <Text style={[st.selectText, !chosen && { color: colors.ink400 }]} numberOfLines={1}>
            {chosen?.label ?? f.placeholder ?? "Choose"}
          </Text>
          <ChevronDown size={18} color={colors.ink500} />
        </Pressable>
        {open ? (
          <View style={st.options}>
            {f.options.map((o) => (
              <Pressable
                key={o.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: o.value === text }}
                onPress={() => {
                  setOpen(false);
                  onChange(f, o.value, true);
                }}
                style={({ pressed }) => [st.option, (pressed || o.value === text) && { backgroundColor: colors.brand50 }]}
              >
                <Text style={[st.optionText, o.value === text && { color: colors.brand800, fontWeight: "700" }]}>{o.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {errorText}
      </View>
    );
  }

  if (f.type === "timeranges") {
    const ranges = Array.isArray(v) ? v : [];
    const set = (next: TimeRange[]) => onChange(f, next, false);
    return (
      <View style={[st.full, { gap: 8 }]}>
        <Label field={f} text={f.label} />
        {ranges.map((r, i) => (
          <View key={i} style={st.rangeRow}>
            <TextInput
              value={r.from}
              placeholder="From"
              placeholderTextColor={colors.ink400}
              keyboardType="numbers-and-punctuation"
              maxLength={5}
              accessibilityLabel={`${f.label} ${i + 1} from`}
              onChangeText={(t) => set(ranges.map((x, j) => (j === i ? { ...x, from: t } : x)))}
              onBlur={() => set(ranges.map((x, j) => (j === i ? { ...x, from: normalizeTime(x.from) } : x)))}
              style={[st.input, { flex: 1 }]}
            />
            <Text style={st.muted}>to</Text>
            <TextInput
              value={r.to}
              placeholder="To"
              placeholderTextColor={colors.ink400}
              keyboardType="numbers-and-punctuation"
              maxLength={5}
              accessibilityLabel={`${f.label} ${i + 1} to`}
              onChangeText={(t) => set(ranges.map((x, j) => (j === i ? { ...x, to: t } : x)))}
              onBlur={() => set(ranges.map((x, j) => (j === i ? { ...x, to: normalizeTime(x.to) } : x)))}
              style={[st.input, { flex: 1 }]}
            />
            <IconButton label={`Remove ${f.label} ${i + 1}`} onPress={() => set(ranges.filter((_, j) => j !== i))}>
              <X size={18} color={colors.ink400} />
            </IconButton>
          </View>
        ))}
        {ranges.length < (f.max ?? 6) ? (
          <Pressable accessibilityRole="button" onPress={() => set([...ranges, { from: "", to: "" }])} style={st.add}>
            <Plus size={18} color={colors.brand700} />
            <Text style={st.addText}>Add time (24-hour, e.g. 14:07)</Text>
          </Pressable>
        ) : null}
        {errorText}
      </View>
    );
  }

  return (
    <View style={[width, { gap: 6 }]}>
      <Label field={f} text={label} />
      {f.type === "date" ? (
        <View style={st.chips}>
          {[
            { label: "Today", value: localDate(0) },
            { label: "Yesterday", value: localDate(1) },
          ].map((d) => (
            <Pressable key={d.label} accessibilityRole="radio" accessibilityState={{ checked: text === d.value }} onPress={() => onChange(f, d.value, true)} style={[st.chip, text === d.value && st.chipOn]}>
              <Text style={[st.chipText, text === d.value && { color: colors.brand800 }]}>{d.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <TextInput
        value={text}
        placeholder={f.type === "date" ? "YYYY-MM-DD" : f.type === "time" ? "HH:MM" : "placeholder" in f ? f.placeholder : undefined}
        placeholderTextColor={colors.ink400}
        accessibilityLabel={label}
        multiline={f.type === "textarea"}
        maxLength={f.type === "text" || f.type === "textarea" ? (f.maxLength ?? 4000) : f.type === "date" ? 10 : f.type === "time" ? 5 : 30}
        keyboardType={f.type === "number" ? "decimal-pad" : f.type === "date" || f.type === "time" ? "numbers-and-punctuation" : "default"}
        onChangeText={(t) => onChange(f, t, false)}
        onBlur={() => onChange(f, f.type === "time" ? normalizeTime(text) : text, true)}
        style={[st.input, f.type === "textarea" && st.textarea, error ? st.inputError : null]}
      />
      {errorText}
    </View>
  );
}

const st = StyleSheet.create({
  bar: { flexGrow: 0, borderBottomWidth: 1, borderBottomColor: colors.line, backgroundColor: colors.brand50 },
  barContent: { alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  barChip: { borderWidth: 1, borderColor: colors.brand200, backgroundColor: colors.white, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  barChipText: { fontSize: 14, fontWeight: "600", color: colors.brand800 },
  sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  sheetTitle: { flex: 1, textAlign: "center", fontSize: 17, fontWeight: "700", color: colors.ink900 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
  body: { padding: 16, gap: 14 },
  foot: { padding: 16, borderTopWidth: 1, borderTopColor: colors.line },
  muted: { fontSize: 14, color: colors.ink500 },
  error: { color: colors.danger600, backgroundColor: colors.danger50, borderRadius: 10, padding: 10, fontSize: 14 },
  notice: { flexDirection: "row", gap: 8, alignItems: "flex-start", backgroundColor: colors.brand50, borderRadius: 10, padding: 10 },
  noticeWarn: { backgroundColor: "#FFF8E6" },
  noticeText: { flex: 1, fontSize: 14, color: colors.brand800 },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 14 },
  full: { width: "100%" },
  half: { width: "48%" },
  section: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12, gap: 2 },
  sectionTitle: { fontSize: 15, fontWeight: "700", color: colors.ink900 },
  label: { fontSize: 14, fontWeight: "600", color: colors.ink800 },
  help: { fontSize: 12, color: colors.ink500 },
  input: { minHeight: 46, borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, fontSize: 16, color: colors.ink900, backgroundColor: colors.white },
  inputError: { borderColor: colors.danger600 },
  textarea: { minHeight: 90, paddingTop: 10, textAlignVertical: "top" },
  fieldError: { fontSize: 12, color: colors.danger600 },
  select: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  selectText: { flex: 1, fontSize: 16, color: colors.ink900 },
  options: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, overflow: "hidden" },
  option: { paddingHorizontal: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  optionText: { fontSize: 15, color: colors.ink900 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { paddingHorizontal: 16, height: 38, borderRadius: 19, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  chipOn: { backgroundColor: colors.brand50, borderColor: colors.brand300 },
  chipText: { fontSize: 14, fontWeight: "600", color: colors.ink700 },
  rangeRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  add: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 6 },
  addText: { fontSize: 15, fontWeight: "600", color: colors.brand700 },
  sum: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", backgroundColor: colors.canvas, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  sumLabel: { fontSize: 13, fontWeight: "600", color: colors.ink500 },
  sumValue: { fontSize: 20, fontWeight: "800", color: colors.ink900 },
  sumUnit: { fontSize: 14, fontWeight: "600", color: colors.ink600 },
});
