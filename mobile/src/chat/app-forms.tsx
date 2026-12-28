import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { ChevronDown, ClipboardList, ClipboardPaste, Info, Plus, TriangleAlert, X } from "lucide-react-native";
import { config } from "@/lib/config";
import { FormCache, isCompleteDate, keepTyped, onlyTyped, refreshKey } from "@/lib/form-cache";
import { fillFromReport, parseReport, reportFormat, type FillResult, type ParsedReport } from "@/lib/report-paste";
import { failureFields, reasonList, withUsualReason } from "@/lib/site-reasons";
import { onSessionCacheCleared, reuseRows, useCachedState } from "@/lib/session-cache";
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

const NO_FORMS: ChannelForm[] = [];
const NO_ENTRIES: FormEntryRef[] = [];

/** The forms a channel offers (e.g. "Daily generation" from Diwakar Suite). Empty outside channels. */
export function useChannelForms(conversationId: string, isChannel: boolean) {
  const [forms, setForms] = useCachedState<ChannelForm[]>(`conv-forms:${conversationId}`, NO_FORMS);
  const reload = useCallback(async () => {
    if (!isChannel) return;
    const { data, error } = await supabase.rpc("list_app_forms", { p_conversation_id: conversationId });
    // Before the forms database update is applied the function doesn't exist: no forms.
    if (error) return;
    const list = (data ?? []).map((f) => ({ id: f.id, name: f.name, description: f.description }));
    setForms((prev) => reuseRows(prev, list, (f) => f.id));
  }, [conversationId, isChannel, setForms]);
  useEffect(() => {
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload]);
  // Fetch the forms once the channel has settled, so the button opens them at once.
  useEffect(() => {
    if (!forms.length) return;
    const t = setTimeout(() => forms.slice(0, 3).forEach((f) => formCache.ahead(f.id)), 250);
    return () => clearTimeout(t);
  }, [forms]);
  return { forms, reload };
}

/** A post that is a form entry the viewer may correct (they filled it, own the team, or are an admin). */
export type FormEntryRef = { messageId: string; formId: string; editCount: number };

/** The editable form entries in a channel, by post. Reloads when refreshKey changes (e.g. cards arrive). */
export function useFormEntries(conversationId: string, isChannel: boolean, refreshKey: number) {
  const [rows, setRows] = useCachedState<FormEntryRef[]>(`conv-form-entries:${conversationId}`, NO_ENTRIES);
  const reload = useCallback(async () => {
    if (!isChannel) return;
    const { data, error } = await supabase.rpc("list_app_form_entries", { p_conversation_id: conversationId });
    if (error) return;
    const list = (data ?? []).map((e) => ({ messageId: e.message_id, formId: e.form_id, editCount: e.edit_count }));
    setRows((prev) => reuseRows(prev, list, (e) => e.messageId));
  }, [conversationId, isChannel, setRows]);
  useEffect(() => {
    if (!refreshKey) return; // the cards are still loading
    const t = setTimeout(() => void reload(), 0);
    return () => clearTimeout(t);
  }, [reload, refreshKey]);
  const entries = useMemo(() => new Map(rows.map((e) => [e.messageId, e])), [rows]);
  return { entries, reload };
}

/** The answers of an entry, to correct them. */
export async function getFormEntry(messageId: string): Promise<{ formId: string; values: FormValues }> {
  const { data, error } = await supabase.rpc("get_app_form_entry", { p_message_id: messageId });
  const row = data?.[0];
  if (error || !row) throw new Error("This entry can't be changed any more, or you can't change it.");
  return { formId: row.form_id, values: (row.answers ?? {}) as FormValues };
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
async function formApi<T>(path: string, values: FormValues, editMessageId?: string): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new FormApiError("Your session has expired. Please sign in again.");
  let res: Response;
  try {
    res = await fetch(`${config.siteUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ values, editMessageId }),
    });
  } catch {
    throw new FormApiError("Can't reach the server. Check your connection and try again.");
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: { message?: string }; message?: string; errors?: Record<string, string> }) | null;
  if (res.status === 422 && json) throw new FormApiError(json.message ?? "Please check the highlighted answers.", json.errors ?? {});
  if (!res.ok || !json) throw new FormApiError(json?.error?.message ?? `Request failed (${res.status}).`);
  return json;
}

/** Forms already fetched in this session, so they open at once. */
const formCache = new FormCache<FormDefinition>((formId, values) =>
  formApi<{ form: FormDefinition }>(`/api/forms/${formId}/open`, values as FormValues).then((r) => r.form),
);
onSessionCacheCleared(() => formCache.clear());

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
export function AppFormSheet({
  form,
  pastedText,
  edit,
  onClose,
}: {
  form: ChannelForm | null;
  /** A report pasted in the channel (the WhatsApp daily generation text): fills the form from it once it opens. */
  pastedText?: string | null;
  /** Correcting an earlier entry: its post and the answers it was sent with. */
  edit?: { messageId: string; values: FormValues } | null;
  onClose: () => void;
}) {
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
  // Pasted report: the box, what was filled, and a report waiting for the form to reload (new site's inverters).
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteResult, setPasteResult] = useState<Pick<FillResult, "filled" | "notes"> | null>(null);
  const [pasteFilling, setPasteFilling] = useState(false);
  const pendingReport = useRef<ParsedReport | null>(null);
  const initialPaste = useRef<string | null>(null);
  const initialEdit = useRef<FormValues | null>(null);
  const editing = edit ?? null;

  // Remembered forms arrive twice (at once, then checked): what was typed in between always stays.
  const latest = useRef<FormValues>({});
  const typed = useRef<Set<string>>(new Set());
  const dateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    latest.current = values;
  }, [values]);

  const load = useCallback(
    async (current: FormValues, base: FormDefinition | null, onScreen: FormDefinition | null = null) => {
      if (!form) return;
      const n = ++request.current;
      if (dateTimer.current) clearTimeout(dateTimer.current);
      const key = refreshKey(base, current);
      const sent = base ? valuesToSend(base, current) : {};
      if (!onScreen) typed.current = new Set();

      const show = (next: FormDefinition, now: FormValues) => {
        let start = keepTyped(initialValues(next, now), now, typed.current);
        loaded.current = start;
        const report = pendingReport.current;
        pendingReport.current = null;
        if (report) {
          // The form now has this site's boxes: fill the rest of the report into them.
          const filled = fillFromReport(next.fields, start, report);
          start = filled.values as FormValues;
          typed.current = new Set(Object.keys(start));
          setPasteResult({ filled: filled.filled, notes: filled.notes });
        }
        setDef(next);
        setValues(start);
        setLoadError(null);
        setRefreshing(false);
        setPasteFilling(false);
      };

      // Seen before for this site and date: on screen at once, then checked again quietly.
      const seen = onScreen ? { form: onScreen, fresh: false } : formCache.peek(form.id, key);
      if (seen && !onScreen) show(seen.form, current);
      else if (base && !onScreen) setRefreshing(true);
      if (seen?.fresh) return;
      try {
        const next = await formCache.load(form.id, key, sent);
        if (n !== request.current) return;
        if (seen && JSON.stringify(seen.form) === JSON.stringify(next)) return;
        show(next, base ? latest.current : onlyTyped(latest.current, typed.current));
      } catch (e) {
        if (n !== request.current || seen) return;
        pendingReport.current = null;
        setRefreshing(false);
        setPasteFilling(false);
        if (base) setMessage(e instanceof Error ? e.message : "Couldn't update the form.");
        else setLoadError(e instanceof Error ? e.message : "Couldn't open the form.");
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
      setPasteResult(null);
      setPasteText(pastedText ?? "");
      setPasteOpen(false);
      setPasteFilling(false);
      setRefreshing(false);
      pendingReport.current = null;
      initialPaste.current = pastedText?.trim() ? pastedText : null;
      initialEdit.current = edit?.values ?? null;
      void load({}, null);
    }, 0);
    return () => clearTimeout(t);
    // pastedText and edit are read once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, load]);

  /** Fills the answers from a pasted report. If the site or date reloads the form, fills again after it has. */
  const applyReport = useCallback(
    (text: string) => {
      if (!def) return;
      const report = parseReport(text);
      const result = fillFromReport(def.fields, values, report);
      if (result.filled.length === 0) {
        setPasteResult({ filled: [], notes: ["Nothing in the pasted text matched this form. Paste the whole report, starting with its first line."] });
        return;
      }
      setErrors({});
      setMessage(null);
      setPasteOpen(false);
      const next = result.values as FormValues;
      typed.current = new Set(Object.keys(next));
      setValues(next);
      setPasteResult({ filled: result.filled, notes: result.notes });
      if (result.needsRefresh) {
        pendingReport.current = report;
        setPasteFilling(true);
        void load(next, def);
      }
    },
    [def, values, load],
  );

  // Correcting an entry: put its answers back. If the site or date decides the boxes, reload for them first.
  useEffect(() => {
    if (!def || !initialEdit.current) return;
    const saved = initialEdit.current;
    initialEdit.current = null;
    const t = setTimeout(() => {
      const merged: FormValues = { ...values, ...saved };
      setValues(merged);
      typed.current = new Set(Object.keys(merged));
      const reload = def.fields.some((f) => isInput(f) && f.refresh && JSON.stringify(values[f.id] ?? "") !== JSON.stringify(merged[f.id] ?? ""));
      if (reload) void load(merged, def);
    }, 0);
    return () => clearTimeout(t);
  }, [def, values, load]);

  // A report pasted in the channel: fill it in as soon as the form has opened.
  useEffect(() => {
    if (!def || !initialPaste.current) return;
    const text = initialPaste.current;
    initialPaste.current = null;
    const t = setTimeout(() => applyReport(text), 0);
    return () => clearTimeout(t);
  }, [def, applyReport]);

  // The site and date in a pasted report are known before "Fill the form" is pressed: fetch that form now.
  useEffect(() => {
    if (!form || !def || !pasteOpen || !pasteText.trim()) return;
    const t = setTimeout(() => {
      const next = fillFromReport(def.fields, values, parseReport(pasteText));
      if (next.needsRefresh) formCache.ahead(form.id, refreshKey(def, next.values), valuesToSend(def, next.values as FormValues));
    }, 250);
    return () => clearTimeout(t);
  }, [form, def, values, pasteOpen, pasteText]);

  function change(field: InputField, value: FormValue, refreshNow: boolean) {
    const plain: FormValues = { ...values, [field.id]: value };
    // Grid failure at this site: its usual reason is filled in, ready to change.
    const next = withUsualReason(def?.fields ?? [], plain, field.id);
    if (next !== plain) typed.current.add(failureFields(def!.fields)!.reasonId);
    setValues(next);
    setErrors((cur) => {
      if (!cur[field.id]) return cur;
      const { [field.id]: _, ...rest } = cur;
      return rest;
    });
    typed.current.add(field.id);
    if (!field.refresh || !refreshNow || !def || JSON.stringify(loaded.current[field.id] ?? "") === JSON.stringify(value ?? "")) return;
    if (field.type !== "date") return void load(next, def);
    // Not while a date is half typed or cleared, only once it stands still.
    if (dateTimer.current) clearTimeout(dateTimer.current);
    if (isCompleteDate(value)) dateTimer.current = setTimeout(() => void load({ ...latest.current, [field.id]: value }, def), 500);
  }

  async function submit() {
    if (!form || !def) return;
    setMessage(null);
    const found = checkValues(def, values);
    setErrors(found);
    if (Object.keys(found).length) return setMessage("Please fill the highlighted answers.");
    setBusy(true);
    try {
      const res = await formApi<{ ok: true; message: string | null }>(`/api/forms/${form.id}/submit`, valuesToSend(def, values), editing?.messageId);
      formCache.forget(form.id);
      onClose();
      if (res.message) Alert.alert(form.name, res.message);
      else if (editing) Alert.alert("Entry corrected", "The post in the channel is updated.");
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
            {(editing ? "Edit: " : "") + (def?.title ?? form?.name ?? "Form")}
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
              {editing ? (
                <View style={st.notice}>
                  <Info size={16} color={colors.brand700} />
                  <Text style={st.noticeText}>You&apos;re correcting an entry already posted in the channel. Saving updates that post and the Suite&apos;s record; the change is kept with your name.</Text>
                </View>
              ) : null}
              <PasteReport
                open={pasteOpen}
                format={pasteOpen ? reportFormat(def.fields, values) : null}
                text={pasteText}
                result={pasteFilling ? null : pasteResult}
                filling={pasteFilling}
                onOpen={() => setPasteOpen(true)}
                onCancel={() => setPasteOpen(false)}
                onText={setPasteText}
                onFill={() => applyReport(pasteText)}
                onDismiss={() => setPasteResult(null)}
              />
              {message ? <Text style={st.error}>{message}</Text> : null}
              <View style={[st.grid, refreshing && { opacity: 0.6 }]} pointerEvents={refreshing ? "none" : "auto"}>
                {def.fields.map((f, i) =>
                  isVisible(f, values) ? <FieldView key={(f.id ?? "") + i} field={f} values={values} reasons={isInput(f) ? reasonList(def.fields, values, f.id) : null} error={isInput(f) ? errors[f.id] : undefined} onChange={change} /> : null,
                )}
              </View>
            </ScrollView>
            <View style={[st.foot, { paddingBottom: Math.max(insets.bottom, 16) }]}>
              <Button title={editing ? "Save correction" : (def.submitLabel ?? "Send")} onPress={() => void submit()} loading={busy} disabled={refreshing} />
            </View>
          </>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** "Paste report": fill the form from the text technicians already write (the WhatsApp daily report). */
function PasteReport({
  open,
  format,
  text,
  result,
  filling,
  onOpen,
  onCancel,
  onText,
  onFill,
  onDismiss,
}: {
  open: boolean;
  /** The blank format for the chosen site and date. */
  format: ReturnType<typeof reportFormat> | null;
  text: string;
  result: Pick<FillResult, "filled" | "notes"> | null;
  filling: boolean;
  onOpen: () => void;
  onCancel: () => void;
  onText: (text: string) => void;
  onFill: () => void;
  onDismiss: () => void;
}) {
  const [showFormat, setShowFormat] = useState(false);
  const [copied, setCopied] = useState(false);
  if (filling) {
    return (
      <View style={st.notice} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={colors.brand700} />
        <Text style={st.noticeText}>Filling the form from the report...</Text>
      </View>
    );
  }
  if (open) {
    return (
      <View style={st.pasteBox}>
        <Text style={st.label}>Paste the daily report</Text>
        <Text style={st.help}>The whole text, from &quot;Daily Generation Report&quot; to the end. You can check every answer before sending.</Text>
        {format ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showFormat }} onPress={() => setShowFormat((v) => !v)} hitSlop={8} style={{ alignSelf: "flex-start" }}>
            <Text style={st.addText}>{showFormat ? "Hide the format" : "See the format"}</Text>
          </Pressable>
        ) : null}
        {showFormat && format ? (
          <View style={st.format}>
            <Text style={st.formatText} selectable>
              {format.text}
            </Text>
            <Text style={st.help}>
              Put your readings in place of ____.{format.weather.length ? ` Weather: ${format.weather.join(", ")}.` : ""} For a failure, write the times and the reason, for example: Grid Failure:- 14:07 to 14:25, supply outage.
            </Text>
            <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
              <Button
                title={copied ? "Copied" : "Copy format"}
                variant="secondary"
                onPress={() =>
                  void Clipboard.setStringAsync(format.text).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  })
                }
              />
              <Button
                title="Fill it in here"
                variant="secondary"
                disabled={!!text.trim()}
                onPress={() => {
                  onText(format.text);
                  setShowFormat(false);
                }}
              />
            </View>
          </View>
        ) : null}
        <TextInput
          style={[st.input, st.textarea, { minHeight: 140 }]}
          multiline
          autoFocus
          value={text}
          onChangeText={onText}
          placeholder={"📊 Daily Generation Report\n📍 Plant: 4.45 MW | Thikariya site\n📅 Date: 13/12/2026\n..."}
          placeholderTextColor={colors.ink400}
          accessibilityLabel="Paste the daily report"
        />
        <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
          <Button title="Cancel" variant="secondary" onPress={onCancel} />
          <Button title="Fill the form" onPress={onFill} disabled={!text.trim()} />
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      {result ? (
        <View style={[st.pasteResult, !result.filled.length && st.noticeWarn]} accessibilityLiveRegion="polite">
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            <Text style={[st.pasteResultTitle, !result.filled.length && { color: colors.warning600 }]}>
              {result.filled.length ? `Filled ${result.filled.length} answers from the report. Check them, then send.` : "Couldn't read the report."}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Hide" onPress={onDismiss} hitSlop={10}>
              <X size={16} color={colors.ink500} />
            </Pressable>
          </View>
          {result.notes.map((n) => (
            <Text key={n} style={st.pasteNote}>
              • {n}
            </Text>
          ))}
        </View>
      ) : null}
      <Pressable accessibilityRole="button" onPress={onOpen} style={st.add}>
        <ClipboardPaste size={18} color={colors.brand700} />
        <Text style={st.addText}>{result ? "Paste another report" : "Paste report"}</Text>
      </Pressable>
    </View>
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

function FieldView({ field: f, values, reasons, error, onChange }: { field: FormField; values: FormValues; reasons?: string[] | null; error?: string; onChange: (field: InputField, value: FormValue, refreshNow: boolean) => void }) {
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
      {reasons ? (
        <>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((o) => !o)} style={[st.input, st.select]}>
            <Text style={st.selectText}>Choose a reason</Text>
            <ChevronDown size={18} color={colors.ink500} />
          </Pressable>
          {open ? (
            <View style={st.options}>
              {reasons.map((r) => (
                <Pressable
                  key={r}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: r === text }}
                  onPress={() => {
                    setOpen(false);
                    onChange(f, r, true);
                  }}
                  style={({ pressed }) => [st.option, (pressed || r === text) && { backgroundColor: colors.brand50 }]}
                >
                  <Text style={[st.optionText, r === text && { color: colors.brand800, fontWeight: "700" }]}>{r}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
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
  pasteBox: { gap: 8, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.canvas, borderRadius: 12, padding: 12 },
  format: { gap: 8, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, borderRadius: 10, padding: 10 },
  formatText: { fontSize: 14, lineHeight: 20, color: colors.ink800 },
  pasteResult: { gap: 4, backgroundColor: colors.success50, borderRadius: 10, padding: 10 },
  pasteResultTitle: { flex: 1, fontSize: 14, fontWeight: "600", color: colors.success600 },
  pasteNote: { fontSize: 13, color: colors.warning600 },
  sumUnit: { fontSize: 14, fontWeight: "600", color: colors.ink600 },
});
