"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Info, Plus, TriangleAlert, X } from "lucide-react";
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
import { useToast } from "@/components/ui/toast";
import { FormApiError, openForm, submitForm, type ChannelForm } from "./use-channel-forms";

const WIDTH = {
  full: "col-span-12",
  half: "col-span-12 sm:col-span-6",
  third: "col-span-12 sm:col-span-4",
  quarter: "col-span-6 sm:col-span-3",
} as const;

/** Fills a channel form (e.g. the Diwakar Suite daily generation form) and posts the result in the channel. */
export function AppFormDialog({ form, onClose }: { form: ChannelForm | null; onClose: () => void }) {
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

  const load = useCallback(
    async (current: FormValues, base: FormDefinition | null) => {
      if (!form) return;
      const n = ++request.current;
      if (base) setRefreshing(true);
      try {
        const next = await openForm(form.id, base ? valuesToSend(base, current) : {});
        if (n !== request.current) return;
        const start = initialValues(next, current);
        loaded.current = start;
        setDef(next);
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
    const next = { ...values, [field.id]: value };
    setValues(next);
    if (errors[field.id]) setErrors(({ [field.id]: _, ...rest }) => rest);
    if (field.refresh && refreshNow && def && JSON.stringify(loaded.current[field.id] ?? "") !== JSON.stringify(value ?? "")) void load(next, def);
  }

  async function submit() {
    if (!form || !def) return;
    setMessage(null);
    const found = checkValues(def, values);
    setErrors(found);
    if (Object.keys(found).length) return setMessage("Please fill the highlighted answers.");
    setBusy(true);
    try {
      const res = await submitForm(form.id, valuesToSend(def, values));
      push({ tone: "success", title: res.message ?? `${form.name} sent`, description: res.message ? undefined : "Posted in the channel." });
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
      size="lg"
      title={def?.title ?? form?.name ?? "Form"}
      description={def?.description ?? form?.description ?? undefined}
      footer={
        def ? (
          <>
            <Button onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} disabled={refreshing} onClick={() => void submit()}>
              {def.submitLabel ?? "Send"}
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
          <FormError message={message} />
          <div className={clsx("grid grid-cols-12 gap-x-3 gap-y-3 transition-opacity", refreshing && "pointer-events-none opacity-60")} aria-busy={refreshing}>
            {def.fields.map((f, i) =>
              isVisible(f, values) ? <FieldView key={(f.id ?? "") + i} field={f} values={values} error={isInput(f) ? errors[f.id] : undefined} onChange={change} /> : null,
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
  error,
  onChange,
}: {
  field: FormField;
  values: FormValues;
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

  return (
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
}
