/**
 * Channel forms: the form format another company app (e.g. Diwakar Suite)
 * sends, and the rules for which fields show, totals and required checks.
 * A copy of the website's src/lib/app-forms.ts (the server checks the format
 * before it reaches the app). Contract: docs/CHANNEL-FORMS.md.
 */

type Scalar = string | number | boolean;
type Option = { value: string; label: string };
type ShowIf = { field: string; equals: Scalar | Scalar[] };
type Common = { id: string; label: string; help?: string; required?: boolean; width?: "full" | "half" | "third" | "quarter"; showIf?: ShowIf; refresh?: boolean };

export type FormField =
  | { type: "section"; id?: string; label: string; help?: string; showIf?: ShowIf }
  | (Common & { type: "text"; placeholder?: string; maxLength?: number; default?: string })
  | (Common & { type: "textarea"; placeholder?: string; maxLength?: number; default?: string })
  | (Common & { type: "number"; placeholder?: string; min?: number; max?: number; step?: number; unit?: string; default?: number })
  | (Common & { type: "date"; min?: string; max?: string; default?: string })
  | (Common & { type: "time"; default?: string })
  | (Common & { type: "select"; placeholder?: string; options: Option[]; default?: string })
  | (Common & { type: "choice"; options: Option[]; default?: string })
  | (Common & { type: "timeranges"; max?: number })
  | { type: "sum"; id?: string; label: string; of: string[]; unit?: string; decimals?: number; showIf?: ShowIf };
export type InputField = Exclude<FormField, { type: "section" } | { type: "sum" }>;

export type TimeRange = { from: string; to: string };
export type FormValue = string | number | boolean | null | TimeRange[];
export type FormValues = Record<string, FormValue>;

export type FormDefinition = {
  title: string;
  description?: string;
  submitLabel?: string;
  notice?: { tone: "info" | "warn"; text: string };
  fields: FormField[];
  values?: FormValues;
};

export type ChannelForm = { id: string; name: string; description: string | null };

export const isInput = (f: FormField): f is InputField => f.type !== "section" && f.type !== "sum";

export function isVisible(field: FormField, values: FormValues): boolean {
  if (!field.showIf) return true;
  const v = values[field.showIf.field];
  const wanted = Array.isArray(field.showIf.equals) ? field.showIf.equals : [field.showIf.equals];
  return wanted.some((w) => String(w) === String(v ?? ""));
}

export function toNumber(v: FormValue | undefined): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim().replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function sumOf(field: Extract<FormField, { type: "sum" }>, values: FormValues): number {
  return field.of.reduce((total, id) => total + (toNumber(values[id]) ?? 0), 0);
}

export function initialValues(def: FormDefinition, previous: FormValues = {}): FormValues {
  const out: FormValues = {};
  for (const f of def.fields) {
    if (!isInput(f)) continue;
    if (def.values && f.id in def.values) out[f.id] = def.values[f.id]!;
    else if (f.id in previous) out[f.id] = previous[f.id]!;
    else if ("default" in f && f.default !== undefined) out[f.id] = f.default;
    else out[f.id] = f.type === "timeranges" ? [] : "";
  }
  return out;
}

function empty(v: FormValue | undefined) {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
}

export function checkValues(def: FormDefinition, values: FormValues): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of def.fields) {
    if (!isInput(f) || !isVisible(f, values)) continue;
    const v = values[f.id];
    if (empty(v)) {
      if (f.required) errors[f.id] = "Required";
      continue;
    }
    if (f.type === "number") {
      const n = toNumber(v);
      if (n === null) errors[f.id] = "Enter a number";
      else if (f.min !== undefined && n < f.min) errors[f.id] = `At least ${f.min}`;
      else if (f.max !== undefined && n > f.max) errors[f.id] = `At most ${f.max}`;
    } else if (f.type === "date" && typeof v === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) {
      errors[f.id] = "Use YYYY-MM-DD";
    } else if (f.type === "time" && typeof v === "string" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.trim())) {
      errors[f.id] = "Use HH:MM (24-hour)";
    } else if (f.type === "timeranges" && Array.isArray(v)) {
      const ok = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
      if (v.some((r) => !ok(r.from) || !ok(r.to))) errors[f.id] = "Fill both times as HH:MM (24-hour)";
      else if (v.some((r) => r.to <= r.from)) errors[f.id] = "Each end time must be after its start";
    } else if ((f.type === "text" || f.type === "textarea") && typeof v === "string" && f.maxLength && v.length > f.maxLength) {
      errors[f.id] = `Up to ${f.maxLength} characters`;
    }
  }
  return errors;
}

export function valuesToSend(def: FormDefinition, values: FormValues): FormValues {
  const out: FormValues = {};
  for (const f of def.fields) {
    if (!isInput(f) || !isVisible(f, values)) continue;
    const v = values[f.id];
    if (f.type === "number") out[f.id] = toNumber(v);
    else if (f.type === "timeranges") out[f.id] = Array.isArray(v) ? v : [];
    else if (typeof v === "string") out[f.id] = v.trim() === "" ? null : v.trim();
    else out[f.id] = v ?? null;
  }
  return out;
}

/** "1407", "14.07" or "9:5" typed on a phone keypad -> "14:07" / "09:05". */
export function normalizeTime(raw: string): string {
  const t = raw.trim();
  const sep = /^(\d{1,2})[:.](\d{1,2})$/.exec(t);
  if (sep) return `${sep[1]!.padStart(2, "0")}:${sep[2]!.padStart(2, "0")}`;
  if (/^\d{3,4}$/.test(t)) {
    const p = t.padStart(4, "0");
    return `${p.slice(0, 2)}:${p.slice(2)}`;
  }
  return t;
}

/** A date as YYYY-MM-DD in the phone's own time zone (days ago: 0 today, 1 yesterday). */
export function localDate(daysAgo = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatNumber(n: number, decimals = 2) {
  return n.toLocaleString("en-IN", { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
}
