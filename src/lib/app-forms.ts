import { z } from "zod";
import { tableCardSchema } from "@/lib/validation";

/**
 * Channel forms: the form format another company app (e.g. Diwakar Suite)
 * sends to Connect, the answers Connect sends back, and the shared rules both
 * the website and the server use (which fields show, totals, required checks).
 * The phone app has a copy of the same rules in mobile/src/chat/app-forms-logic.ts.
 * The full contract for the other app is in docs/CHANNEL-FORMS.md.
 */

const fieldId = z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/, "field ids use letters, digits and _ . -");
const scalar = z.union([z.string().max(200), z.number(), z.boolean()]);
const option = z.object({ value: z.string().min(1).max(100), label: z.string().min(1).max(100) });
const timeText = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM");
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

/** Show the field only when another field has one of these values. */
const showIf = z.object({ field: fieldId, equals: z.union([scalar, z.array(scalar).max(20)]) });

const common = {
  id: fieldId,
  label: z.string().trim().min(1).max(120),
  help: z.string().max(300).optional(),
  required: z.boolean().optional(),
  width: z.enum(["full", "half", "third", "quarter"]).optional(),
  showIf: showIf.optional(),
  /** Ask the other app for the form again when this field changes (e.g. the site decides the inverters). */
  refresh: z.boolean().optional(),
};

export const formFieldSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("section"), id: fieldId.optional(), label: z.string().trim().min(1).max(120), help: z.string().max(300).optional(), showIf: showIf.optional() }),
  z.object({ type: z.literal("text"), ...common, placeholder: z.string().max(100).optional(), maxLength: z.number().int().min(1).max(4000).optional(), default: z.string().max(4000).optional() }),
  z.object({ type: z.literal("textarea"), ...common, placeholder: z.string().max(200).optional(), maxLength: z.number().int().min(1).max(4000).optional(), default: z.string().max(4000).optional() }),
  z.object({
    type: z.literal("number"),
    ...common,
    placeholder: z.string().max(100).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().positive().optional(),
    unit: z.string().max(20).optional(),
    default: z.number().optional(),
  }),
  z.object({ type: z.literal("date"), ...common, min: dateText.optional(), max: dateText.optional(), default: dateText.optional() }),
  z.object({ type: z.literal("time"), ...common, default: timeText.optional() }),
  z.object({ type: z.literal("select"), ...common, placeholder: z.string().max(100).optional(), options: z.array(option).max(200), default: z.string().max(100).optional() }),
  /** A few buttons side by side, e.g. Yes / No. */
  z.object({ type: z.literal("choice"), ...common, options: z.array(option).max(8), default: z.string().max(100).optional() }),
  /** One or more "from - to" times, e.g. grid outages in a day. */
  z.object({ type: z.literal("timeranges"), ...common, max: z.number().int().min(1).max(12).optional() }),
  /** A live total of number fields (display only, not sent). */
  z.object({ type: z.literal("sum"), id: fieldId.optional(), label: z.string().trim().min(1).max(120), of: z.array(fieldId).min(1).max(100), unit: z.string().max(20).optional(), decimals: z.number().int().min(0).max(4).optional(), showIf: showIf.optional() }),
]);
export type FormField = z.infer<typeof formFieldSchema>;
export type InputField = Exclude<FormField, { type: "section" } | { type: "sum" }>;

export const timeRangeSchema = z.object({ from: timeText, to: timeText });
export type TimeRange = z.infer<typeof timeRangeSchema>;
export const formValueSchema = z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null(), z.array(timeRangeSchema).max(12)]);
export type FormValue = z.infer<typeof formValueSchema>;
export const formValuesSchema = z.record(fieldId, formValueSchema).refine((v) => Object.keys(v).length <= 200, "too many answers");
export type FormValues = Record<string, FormValue>;

/** What the other app answers when Connect opens (or refreshes) a form. */
export const formDefinitionSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(300).optional(),
  submitLabel: z.string().trim().min(1).max(40).optional(),
  /** A note above the fields, e.g. "Bassi already has an entry for 08 Dec: sending again replaces it." */
  notice: z.object({ tone: z.enum(["info", "warn"]), text: z.string().max(300) }).optional(),
  fields: z.array(formFieldSchema).min(1).max(150),
  /** Answers to put in (e.g. after a refresh, or an entry being corrected). */
  values: formValuesSchema.optional(),
});
export type FormDefinition = z.infer<typeof formDefinitionSchema>;

/** What the other app answers to a submit. */
export const formSubmitResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    /** Posted in the channel as the member's message. */
    text: z.string().max(4000).optional(),
    card: tableCardSchema.optional(),
    /** Email addresses to @mention (only members of the channel are). */
    mentions: z.array(z.string().email().max(200)).max(20).optional(),
    /** Shown to the member who sent the form. */
    message: z.string().max(200).optional(),
  }),
  z.object({
    ok: z.literal(false),
    message: z.string().max(300).optional(),
    errors: z.record(z.string().max(60), z.string().max(200)).optional(),
  }),
]);
export type FormSubmitResult = z.infer<typeof formSubmitResultSchema>;

/** The request body the website and the phone app send to /api/forms/<id>/open and /submit. */
export const formRequestSchema = z.object({
  values: formValuesSchema.optional(),
  /** Submit only: correct this earlier entry (its post in the channel) instead of posting a new one. */
  editMessageId: z.string().uuid().optional(),
});

// ---------------------------------------------------------------------------
// Shared rules
// ---------------------------------------------------------------------------

export const isInput = (f: FormField): f is InputField => f.type !== "section" && f.type !== "sum";

export function isVisible(field: FormField, values: FormValues): boolean {
  if (!field.showIf) return true;
  const v = values[field.showIf.field];
  const wanted = Array.isArray(field.showIf.equals) ? field.showIf.equals : [field.showIf.equals];
  return wanted.some((w) => String(w) === String(v ?? ""));
}

/**
 * A list the member must choose from but that came empty (e.g. "Site" for someone who has
 * no sites in Diwakar Suite): the form can't be filled, so they are told why instead.
 */
export function emptyRequiredList(def: FormDefinition, values: FormValues = {}): string | null {
  const now = { ...values, ...def.values };
  for (const f of def.fields) if ((f.type === "select" || f.type === "choice") && f.options.length === 0 && f.required && isVisible(f, now)) return f.label;
  return null;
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

/** Starting answers: the other app's values first, then each field's default, else what was typed before. */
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

/** Checks before sending (the other app checks again). Returns field id -> message. */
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
    } else if (f.type === "timeranges" && Array.isArray(v)) {
      if (v.some((r) => !/^\d{2}:\d{2}$/.test(r.from) || !/^\d{2}:\d{2}$/.test(r.to))) errors[f.id] = "Fill both times (HH:MM)";
      else if (v.some((r) => r.to <= r.from)) errors[f.id] = "Each end time must be after its start";
    } else if ((f.type === "text" || f.type === "textarea") && typeof v === "string" && f.maxLength && v.length > f.maxLength) {
      errors[f.id] = `Up to ${f.maxLength} characters`;
    }
  }
  return errors;
}

/** The answers to send: only visible input fields, numbers as numbers, text trimmed. */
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

export function formatNumber(n: number, decimals = 2) {
  return n.toLocaleString("en-IN", { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
}
