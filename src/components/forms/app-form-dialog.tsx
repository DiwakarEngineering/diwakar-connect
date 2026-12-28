"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ClipboardPaste, Info, Plus, TriangleAlert, X } from "lucide-react";
import {
  checkValues,
  formatNumber,
  initialValues,
  isInput,
  isVisible,
  sumOf,
  valuesToSend,
  type FormDefinition,
  type FormField,
  type FormValue,
  type FormValues,
  type InputField,
  type TimeRange,
} from "@/lib/app-forms";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FormError, Input, Select, Textarea } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { isCompleteDate, keepTyped, onlyTyped, refreshKey } from "@/lib/form-cache";
import { onSessionCacheCleared } from "@/lib/session-cache";
import { fillFromReport, parseReport, reportFormat, type FillResult, type ParsedReport } from "@/lib/report-paste";
import { failureFields, reasonList, withUsualReason } from "@/lib/site-reasons";
import { useToast } from "@/components/ui/toast";
import { FormApiError, formCache, submitForm, type ChannelForm } from "./use-channel-forms";

const WIDTH = {
  full: "col-span-12",
  half: "col-span-12 sm:col-span-6",
  third: "col-span-12 sm:col-span-4",
  quarter: "col-span-6 sm:col-span-3",
} as const;

/** Answers of a form that was closed without sending or cancelling, so nothing typed is lost. Memory only. */
const drafts = new Map<string, { def: FormDefinition; values: FormValues; at: number }>();
const DRAFT_MS = 12 * 60 * 60_000;
onSessionCacheCleared(() => drafts.clear());

/** Fills a channel form (e.g. the Diwakar Suite daily generation form) and posts the result in the channel. */
export function AppFormDialog({
  form,
  pastedText,
  edit,
  onClose,
}: {
  form: ChannelForm | null;
  /** A report pasted in the channel (e.g. the WhatsApp daily generation text): fills the form from it once it opens. */
  pastedText?: string | null;
  /** Correcting an earlier entry: its post and the answers it was sent with. */
  edit?: { messageId: string; values: FormValues } | null;
  onClose: () => void;
}) {
  const { push } = useToast();
  const [def, setDef] = useState<FormDefinition | null>(null);
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  // The answers the form was last loaded with: a "refresh" field only reloads when it really changed.
  const loaded = useRef<FormValues>({});
  // Pasted report: the box, what was filled, and a report waiting for the form to reload (new site's inverters).
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteResult, setPasteResult] = useState<Pick<FillResult, "filled" | "notes"> | null>(null);
  const pendingReport = useRef<ParsedReport | null>(null);
  const [pasteFilling, setPasteFilling] = useState(false);
  const initialPaste = useRef<string | null>(null);
  const initialEdit = useRef<FormValues | null>(null);
  const editing = edit ?? null;
  // Something was typed or pasted: kept as a draft until it is sent or cancelled.
  const dirty = useRef(false);
  const [restored, setRestored] = useState(false);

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
      pendingReport.current = null;
      setPasteFilling(false);
      setRefreshing(false);
      setRestored(false);
      dirty.current = false;
      initialPaste.current = pastedText?.trim() ? pastedText : null;
      initialEdit.current = edit?.values ?? null;
      const draft = drafts.get(form.id);
      if (draft && !pastedText?.trim() && !edit && Date.now() - draft.at < DRAFT_MS) {
        dirty.current = true;
        typed.current = new Set(Object.keys(draft.values));
        loaded.current = draft.values;
        setRestored(true);
        setDef(draft.def);
        setValues(draft.values);
        void load(draft.values, draft.def, draft.def);
        return;
      }
      void load({}, null);
    }, 0);
    return () => {
      clearTimeout(t);
      dirty.current = false;
    };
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
      dirty.current = true;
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

  useEffect(() => {
    if (form && def && !editing && dirty.current) drafts.set(form.id, { def, values, at: Date.now() });
  }, [form, def, values, editing]);

  function startAgain() {
    if (!form) return;
    drafts.delete(form.id);
    dirty.current = false;
    setRestored(false);
    setErrors({});
    setMessage(null);
    setPasteResult(null);
    setPasteText("");
    void load({}, null);
  }

  function cancel() {
    if (form && !editing) drafts.delete(form.id);
    dirty.current = false;
    onClose();
  }

  // After a failed send, bring the first highlighted answer (or the message) into view.
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!message) return;
    const id = requestAnimationFrame(() => {
      const el = formRef.current;
      const bad = el?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]');
      if (bad) {
        bad.scrollIntoView({ block: "center", behavior: "smooth" });
        bad.focus({ preventScroll: true });
      } else el?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(id);
  }, [message, errors]);

  function change(field: InputField, value: FormValue, refreshNow: boolean) {
    const plain: FormValues = { ...values, [field.id]: value };
    // Grid failure at this site: its usual reason is filled in, ready to change.
    const next = withUsualReason(def?.fields ?? [], plain, field.id);
    if (next !== plain) typed.current.add(failureFields(def!.fields)!.reasonId);
    setValues(next);
    if (errors[field.id]) setErrors(({ [field.id]: _, ...rest }) => rest);
    dirty.current = true;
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
      const res = await submitForm(form.id, valuesToSend(def, values), editing?.messageId);
      push({
        tone: "success",
        title: res.message ?? (editing ? "Entry corrected" : `${form.name} sent`),
        description: res.message ? undefined : editing ? "The post in the channel is updated." : "Posted in the channel.",
      });
      drafts.delete(form.id);
      dirty.current = false;
      formCache.forget(form.id);
      onClose();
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
    <Dialog
      open={form !== null}
      onClose={onClose}
      busy={busy}
      keepOpen={def !== null}
      size="lg"
      title={(editing ? "Edit entry: " : "") + (def?.title ?? form?.name ?? "Form")}
      description={def?.description ?? form?.description ?? undefined}
      footer={
        def ? (
          <>
            <Button onClick={cancel} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} disabled={refreshing} onClick={() => void submit()}>
              {editing ? "Save correction" : (def.submitLabel ?? "Send")}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      {loadError ? (
        <div className="space-y-3">
          <FormError message={loadError} />
          <Button size="sm" onClick={() => void load({}, null)}>
            Try again
          </Button>
        </div>
      ) : !def ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-ink-500">
          <Spinner className="h-4 w-4" /> Opening the form...
        </div>
      ) : (
        <form
          ref={formRef}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {def.notice ? (
            <div
              className={clsx(
                "flex items-start gap-2 rounded-xl px-3 py-2 text-sm",
                def.notice.tone === "warn" ? "bg-warning-50 text-warning-700" : "bg-brand-50 text-brand-800",
              )}
            >
              {def.notice.tone === "warn" ? <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
              <span>{def.notice.text}</span>
            </div>
          ) : null}
          {restored ? (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-800" role="status">
              <span>Your answers from before are still here.</span>
              <button type="button" onClick={startAgain} className="shrink-0 rounded font-medium underline-offset-2 hover:underline">
                Start again
              </button>
            </div>
          ) : null}
          {editing ? (
            <div className="flex items-start gap-2 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-800">
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>You&apos;re correcting an entry already posted in the channel. Saving updates that post and the Suite&apos;s record; the change is kept with your name.</span>
            </div>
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
          <FormError message={message} />
          <div className={clsx("grid grid-cols-12 gap-x-3 gap-y-3 transition-opacity", refreshing && "pointer-events-none opacity-60 duration-200")} aria-busy={refreshing}>
            {def.fields.map((f, i) =>
              isVisible(f, values) ? <FieldView key={(f.id ?? "") + i} field={f} values={values} reasons={isInput(f) ? reasonList(def.fields, values, f.id) : null} error={isInput(f) ? errors[f.id] : undefined} onChange={change} /> : null,
            )}
          </div>
          {/* Lets Enter submit from a single-line box. */}
          <button type="submit" className="hidden" tabIndex={-1} aria-hidden="true" />
        </form>
      )}
    </Dialog>
  );
}

function FieldView({
  field: f,
  values,
  reasons,
  error,
  onChange,
}: {
  field: FormField;
  values: FormValues;
  /** The usual outage reasons for the chosen site, for the reason box. */
  reasons?: string[] | null;
  error?: string;
  onChange: (field: InputField, value: FormValue, refreshNow: boolean) => void;
}) {
  if (f.type === "section") {
    return (
      <div className="col-span-12 border-t border-line pt-3 first:border-t-0 first:pt-0">
        <div className="text-sm font-semibold text-ink-900">{f.label}</div>
        {f.help ? <div className="text-xs text-ink-500">{f.help}</div> : null}
      </div>
    );
  }
  if (f.type === "sum") {
    return (
      <div className="col-span-12 flex items-baseline justify-between rounded-xl bg-canvas px-3 py-2.5">
        <span className="text-xs font-medium text-ink-500">{f.label}</span>
        <span className="text-lg font-bold text-ink-900">
          {formatNumber(sumOf(f, values), f.decimals ?? 2)}
          {f.unit ? <span className="ml-1 text-sm font-semibold text-ink-600">{f.unit}</span> : null}
        </span>
      </div>
    );
  }

  const v = values[f.id];
  const text = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
  const width = WIDTH[f.width ?? (f.type === "number" || f.type === "time" ? "quarter" : f.type === "textarea" || f.type === "timeranges" || f.type === "choice" ? "full" : "half")];
  const label = f.type === "number" && f.unit ? `${f.label} (${f.unit})` : f.label;

  if (f.type === "choice") {
    return (
      <fieldset className={width} data-invalid={error ? "true" : undefined} tabIndex={error ? -1 : undefined}>
        <legend className="mb-1.5 text-sm font-medium text-ink-800">
          {f.label}
          {f.required ? <span className="text-danger-600"> *</span> : null}
        </legend>
        {f.help ? <p className="-mt-1 mb-1.5 text-xs text-ink-500">{f.help}</p> : null}
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={f.label}>
          {f.options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={text === o.value}
              onClick={() => onChange(f, text === o.value && !f.required ? "" : o.value, true)}
              className={clsx(
                "h-9 min-w-[64px] rounded-lg border px-3 text-sm font-medium transition-colors",
                text === o.value ? "border-brand-600 bg-brand-50 text-brand-800" : "border-line bg-white text-ink-700 hover:border-ink-200",
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
        {error ? <p className="mt-1 text-xs text-danger-600">{error}</p> : null}
      </fieldset>
    );
  }

  if (f.type === "timeranges") {
    const ranges = Array.isArray(v) ? v : [];
    const max = f.max ?? 6;
    const set = (next: TimeRange[]) => onChange(f, next, false);
    return (
      <fieldset className={width} data-invalid={error ? "true" : undefined} tabIndex={error ? -1 : undefined}>
        <legend className="mb-1.5 text-sm font-medium text-ink-800">
          {f.label}
          {f.required ? <span className="text-danger-600"> *</span> : null}
        </legend>
        {f.help ? <p className="-mt-1 mb-1.5 text-xs text-ink-500">{f.help}</p> : null}
        <div className="space-y-2">
          {ranges.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input type="time" aria-label={`${f.label} ${i + 1} from`} value={r.from} onChange={(e) => set(ranges.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} className="w-32" />
              <span className="text-sm text-ink-500">to</span>
              <Input type="time" aria-label={`${f.label} ${i + 1} to`} value={r.to} onChange={(e) => set(ranges.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} className="w-32" />
              <Button size="icon-sm" variant="ghost" aria-label={`Remove ${f.label} ${i + 1}`} onClick={() => set(ranges.filter((_, j) => j !== i))}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ))}
          {ranges.length < max ? (
            <Button size="sm" variant="subtle" onClick={() => set([...ranges, { from: "", to: "" }])}>
              <Plus className="h-4 w-4" aria-hidden="true" /> Add time
            </Button>
          ) : null}
        </div>
        {error ? <p className="mt-1 text-xs text-danger-600">{error}</p> : null}
      </fieldset>
    );
  }

  const box = (
    <Field label={label} hint={f.help} error={error} optional={!f.required} className={width}>
      {f.type === "textarea" ? (
        <Textarea rows={3} value={text} placeholder={f.placeholder} maxLength={f.maxLength ?? 4000} onChange={(e) => onChange(f, e.target.value, false)} onBlur={() => onChange(f, text, true)} />
      ) : f.type === "select" ? (
        <Select value={text} onChange={(e) => onChange(f, e.target.value, true)}>
          <option value="">{f.placeholder ?? "Choose"}</option>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : f.type === "number" ? (
        <Input
          type="number"
          inputMode="decimal"
          value={text}
          min={f.min}
          max={f.max}
          step={f.step ?? "any"}
          placeholder={f.placeholder}
          onChange={(e) => onChange(f, e.target.value, false)}
          onBlur={() => onChange(f, text, true)}
          // Scrolling over a focused number box must not change the reading.
          onWheel={(e) => (e.target as HTMLInputElement).blur()}
        />
      ) : f.type === "date" ? (
        <Input type="date" value={text} min={f.min} max={f.max} onChange={(e) => onChange(f, e.target.value, true)} />
      ) : f.type === "time" ? (
        <Input type="time" value={text} onChange={(e) => onChange(f, e.target.value, false)} onBlur={() => onChange(f, text, true)} />
      ) : (
        <Input type="text" value={text} placeholder={f.placeholder} maxLength={f.maxLength ?? 4000} onChange={(e) => onChange(f, e.target.value, false)} onBlur={() => onChange(f, text, true)} />
      )}
    </Field>
  );
  if (!reasons) return box;
  return (
    <div className={clsx(width, "space-y-2")}>
      {box}
      <Select aria-label="Choose a reason" value={reasons.includes(text) ? text : ""} onChange={(e) => e.target.value && onChange(f, e.target.value, true)}>
        <option value="">{text ? "Own words (choose a usual reason instead)" : "Choose a reason"}</option>
        {reasons.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </Select>
    </div>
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
      <div className="flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-800" role="status">
        <Spinner className="h-4 w-4" /> Filling the form from the report...
      </div>
    );
  }
  if (open) {
    return (
      <div className="space-y-2 rounded-xl border border-line bg-canvas p-3">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="paste-report" className="block text-sm font-medium text-ink-800">
            Paste the daily report
          </label>
          {format ? (
            <button type="button" aria-expanded={showFormat} onClick={() => setShowFormat((v) => !v)} className="rounded text-sm font-medium text-brand-700 hover:underline">
              {showFormat ? "Hide the format" : "See the format"}
            </button>
          ) : null}
        </div>
        <p className="text-xs text-ink-500">The whole text, from &quot;Daily Generation Report&quot; to the end. You can check every answer before sending.</p>
        {showFormat && format ? (
          <div className="space-y-2 rounded-lg border border-line bg-white p-3">
            <pre aria-label="Report format" tabIndex={0} className="max-h-56 overflow-auto whitespace-pre-wrap font-sans text-sm text-ink-800">
              {format.text}
            </pre>
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-ink-500">
              <li>Put your readings in place of ____.</li>
              {format.weather.length ? <li>Weather: {format.weather.join(", ")}.</li> : null}
              <li>For a failure, write the times and the reason, for example: Grid Failure:- 14:07 to 14:25, supply outage.</li>
            </ul>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                onClick={() =>
                  void navigator.clipboard?.writeText(format.text).then(
                    () => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    },
                    () => undefined,
                  )
                }
              >
                {copied ? "Copied" : "Copy format"}
              </Button>
              <Button
                size="sm"
                disabled={!!text.trim()}
                onClick={() => {
                  onText(format.text);
                  setShowFormat(false);
                }}
              >
                Fill it in here
              </Button>
            </div>
          </div>
        ) : null}
        <Textarea id="paste-report" rows={6} value={text} autoFocus onChange={(e) => onText(e.target.value)} placeholder={"📊 Daily Generation Report\n📍 Plant: 4.45 MW | Thikariya site\n📅 Date: 13/12/2026\n..."} />
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" disabled={!text.trim()} onClick={onFill}>
            Fill the form
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {result ? (
        <div className={clsx("rounded-xl px-3 py-2 text-sm", result.filled.length ? "bg-success-50 text-success-700" : "bg-warning-50 text-warning-700")} role="status">
          <div className="flex items-start justify-between gap-2">
            <span className="font-medium">
              {result.filled.length ? `Filled ${result.filled.length} answers from the report. Check them, then send.` : "Couldn't read the report."}
            </span>
            <button type="button" onClick={onDismiss} className="rounded p-0.5 opacity-70 hover:opacity-100" aria-label="Hide">
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          {result.notes.length ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-warning-700">
              {result.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <Button size="sm" variant="subtle" onClick={onOpen}>
        <ClipboardPaste className="h-4 w-4" aria-hidden="true" /> {result ? "Paste another report" : "Paste report"}
      </Button>
    </div>
  );
}
