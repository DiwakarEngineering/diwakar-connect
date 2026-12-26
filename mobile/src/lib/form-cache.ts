/**
 * Channel forms, remembered for this session so they open at once.
 *
 * A form's fields come from the other app (Diwakar Suite), which can take a few
 * seconds to answer. The last answer for the same site and date is shown straight
 * away and checked again in the background; forms are also fetched ahead of time
 * when a channel that has them opens, and when a report is pasted.
 *
 * Memory only, and emptied on sign-out. The phone app uses a copy of this file
 * (`npm run sync-shared` in mobile/).
 */

type Values = Record<string, unknown>;
type Definition = { fields: { type: string; id?: string; refresh?: boolean }[]; values?: Values };
type Entry<D> = { form: D; at: number };

/** Younger than this: shown without asking again. */
const FRESH_MS = 20_000;
/** Older than this: too old to show (yesterday's date, someone else's sites). */
const MAX_AGE_MS = 30 * 60_000;
/** Fetching ahead is skipped while the remembered form is younger than this. */
const AHEAD_MS = 5 * 60_000;
const MAX_ENTRIES = 60;

/** The answers that decide which fields the form has (e.g. site and date), as a key. */
export function refreshKey(def: Definition | null, values: Values): string {
  if (!def) return "";
  return def.fields
    .filter((f) => f.refresh && f.id)
    .map((f) => `${f.id}=${JSON.stringify(values[f.id!] ?? "")}`)
    .join("&");
}

/** Leaves out answers the other app only repeats back, so a remembered form never brings old readings with it. */
function withoutEcho<D extends Definition>(form: D, sent: Values): D {
  if (!form.values) return form;
  const values = Object.fromEntries(Object.entries(form.values).filter(([id, v]) => !(id in sent) || JSON.stringify(sent[id]) !== JSON.stringify(v)));
  return { ...form, values };
}

/** The new form's starting answers, but never over what the person typed in the meantime. */
export function keepTyped<V extends Values>(start: V, now: Values, typed: ReadonlySet<string>): V {
  const out: Values = { ...start };
  for (const id of typed) if (id in out && id in now) out[id] = now[id];
  return out as V;
}

/** Only what the person typed: a remembered default (yesterday's date) must not outlive the form it came with. */
export function onlyTyped<V extends Values>(now: V, typed: ReadonlySet<string>): V {
  return Object.fromEntries(Object.entries(now).filter(([id]) => typed.has(id))) as V;
}

export class FormCache<D extends Definition> {
  private entries = new Map<string, Entry<D>>();
  private running = new Map<string, Promise<D>>();
  private generation = 0;

  constructor(private fetchForm: (formId: string, values: Values) => Promise<D>) {}

  /** The remembered form, and whether it should be checked again. */
  peek(formId: string, key: string): { form: D; fresh: boolean } | null {
    const e = this.entries.get(`${formId}|${key}`);
    const age = e ? Date.now() - e.at : Infinity;
    return e && age < MAX_AGE_MS ? { form: e.form, fresh: age < FRESH_MS } : null;
  }

  /** Asks the other app; a request already under way for the same form, site and date is shared. */
  load(formId: string, key: string, values: Values): Promise<D> {
    const k = `${formId}|${key}`;
    const running = this.running.get(k);
    if (running) return running;
    const generation = this.generation;
    const p = this.fetchForm(formId, values)
      .then((raw) => {
        const form = withoutEcho(raw, values);
        if (generation === this.generation) this.remember(k, form);
        return form;
      })
      .finally(() => {
        if (this.running.get(k) === p) this.running.delete(k);
      });
    this.running.set(k, p);
    return p;
  }

  /** Fetches ahead of time; a failure is left for when the person opens the form. */
  ahead(formId: string, key = "", values: Values = {}) {
    const e = this.entries.get(`${formId}|${key}`);
    if (e && Date.now() - e.at < AHEAD_MS) return;
    this.load(formId, key, values).catch(() => undefined);
  }

  /** After sending: what the form says about that site and day has changed. */
  forget(formId: string) {
    this.generation++;
    this.running.clear();
    for (const k of [...this.entries.keys()]) if (k.startsWith(`${formId}|`)) this.entries.delete(k);
  }

  clear() {
    this.generation++;
    this.running.clear();
    this.entries.clear();
  }

  private remember(k: string, form: D) {
    this.entries.delete(k);
    this.entries.set(k, { form, at: Date.now() });
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
  }
}

/** A date that can be looked up: complete, and not half-typed ("0002-12-26"). */
export const isCompleteDate = (v: unknown) => typeof v === "string" && /^2\d{3}-\d{2}-\d{2}$/.test(v);
