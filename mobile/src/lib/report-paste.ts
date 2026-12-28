/**
 * Pasted daily generation reports -> channel form answers.
 *
 * Technicians already write their day in a fixed text format (the WhatsApp
 * report: "📊 Daily Generation Report", "📍 Plant: …", "INV- 01:- 1359.71 kWh / 22 String"…).
 * Pasting that text in a channel (or in the form's "Paste report" box) fills
 * the channel's form from it; the person checks the answers and sends the form
 * as usual. Nothing is sent until they do.
 *
 * The form's fields come from the other app (Diwakar Suite), so answers are
 * matched to fields by their type, id and label (e.g. a number field labelled
 * "INV-01"), not by fixed ids.
 *
 * The phone app uses a copy of this file and of site-reasons.ts
 * (mobile/src/lib/report-paste.ts, kept in step by `npm run sync-shared` in mobile/).
 */

import { chosenSite, reasonFor, siteKey, withoutTimes } from "@/lib/site-reasons";

export type TimeRange = { from: string; to: string };
export type PasteValue = string | number | boolean | null | TimeRange[];
export type PasteValues = Record<string, PasteValue>;

type Option = { value: string; label: string };
/** The parts of a form field this file needs (both the website's and the app's fields fit). */
export type PasteField = {
  type: string;
  id?: string;
  label: string;
  refresh?: boolean;
  options?: Option[];
  min?: number | string;
  max?: number | string;
};

export type ParsedReport = {
  date: string | null; // YYYY-MM-DD
  site: string | null;
  capacityMw: number | null;
  weather: string | null;
  todayKwh: number | null;
  mtdKwh: number | null;
  insolation: number | null;
  inverters: { no: number; kwh: number; strings: number | null }[];
  /** null = "No" (no fault). */
  faults: { grid: string | null; plant: string | null; inverter: string | null; string: string | null };
  outages: TimeRange[];
  cleaning: { cycle1: string | null; cycle2: string | null; completion: number | null };
};

// ---------------------------------------------------------------------------
// Reading the text
// ---------------------------------------------------------------------------

/** True when the text looks like a daily generation report (worth offering to fill a form). */
export function looksLikeReport(text: string): boolean {
  if (/daily\s+generation\s+report/i.test(text)) return true;
  const invLines = text.split(/\r?\n/).filter((l) => INV_LINE.test(clean(l))).length;
  return invLines >= 3 && /date/i.test(text);
}

const INV_LINE = /^inv(?:erter)?[\s_.-]*0*(\d{1,3})\b\s*[:=\-–—>]*\s*([\d,]+(?:\.\d+)?)?\s*(?:k\s*wh)?\s*(?:\/\s*(\d{1,4})\s*strings?)?/i;

/** Strips emoji, bullets and extra spaces from the start and end of a line. */
function clean(line: string) {
  return line
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu, "")
    // "____" is a blank in the format people copy; a number typed next to it still counts.
    .replace(/_{2,}/g, " ")
    .replace(/^[\s*•·\-–—>]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** "Today:- 15814.64 kWh" -> ["today", "15814.64 kWh"]. */
function keyValue(line: string): [string, string] | null {
  const m = /^([^:]{1,40}?)\s*(?::-|:|=|-\s)\s*(.*)$/.exec(line);
  if (!m) return null;
  return [m[1]!.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim(), m[2]!.trim()];
}

function num(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = /-?\d[\d,]*(?:\.\d+)?|-?\.\d+/.exec(text);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** "No", "Nil", "-", "→ /", "_ %"… mean nothing was filled in. */
function nothing(text: string | null | undefined) {
  if (text === null || text === undefined) return true;
  const t = text.trim();
  return t === "" || /^[\s_\-–—→/\\%.]*$/.test(t) || /^(no|nil|none|na|n\/a|not applicable|ok|normal)\.?$/i.test(t);
}

function isoDate(text: string): string | null {
  let m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(text);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (y < 100) y += 2000;
  }
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "9:54 to 10:14", "14:54–15:36", "2:05 pm - 2:40 pm", "1407-1425". */
function timeRanges(text: string): TimeRange[] {
  const t = String.raw`(\d{1,2})[:.]?(\d{2})\s*(am|pm)?`;
  const re = new RegExp(`${t}\\s*(?:to|till|until|–|—|-)\\s*${t}`, "gi");
  const out: TimeRange[] = [];
  for (const m of text.matchAll(re)) {
    const from = hhmm(m[1]!, m[2]!, m[3] ?? m[6]);
    const to = hhmm(m[4]!, m[5]!, m[6]);
    if (from && to && to > from) out.push({ from, to });
  }
  return out.slice(0, 12);
}

function hhmm(h: string, m: string, ampm?: string): string | null {
  let hour = Number(h);
  const min = Number(m);
  if (ampm) {
    const pm = ampm.toLowerCase() === "pm";
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (pm ? 12 : 0);
  }
  if (hour > 23 || min > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

type Slot = "grid" | "plant" | "inverter" | "string" | "cycle1" | "cycle2" | null;

export function parseReport(text: string): ParsedReport {
  const r: ParsedReport = {
    date: null,
    site: null,
    capacityMw: null,
    weather: null,
    todayKwh: null,
    mtdKwh: null,
    insolation: null,
    inverters: [],
    faults: { grid: null, plant: null, inverter: null, string: null },
    outages: [],
    cleaning: { cycle1: null, cycle2: null, completion: null },
  };
  const raw: Record<Exclude<Slot, null>, string[]> = { grid: [], plant: [], inverter: [], string: [], cycle1: [], cycle2: [] };
  let slot: Slot = null;

  for (const original of text.split(/\r?\n/)) {
    const line = clean(original);
    if (!line) continue;

    const inv = INV_LINE.exec(line);
    if (inv && inv[2]) {
      const no = Number(inv[1]);
      const kwh = num(inv[2]);
      if (kwh !== null && !r.inverters.some((x) => x.no === no)) r.inverters.push({ no, kwh, strings: inv[3] ? Number(inv[3]) : null });
      slot = null;
      continue;
    }

    const kv = keyValue(line);
    const key = kv?.[0] ?? "";
    const value = kv?.[1] ?? "";
    let next: Slot = null;

    if (kv && /^(plant|site|plant name|site name)$/.test(key)) {
      // "04.45 MW | Thikariya site"
      const parts = value.split("|").map((s) => s.trim());
      const cap = parts.find((p) => /mw/i.test(p));
      if (cap) r.capacityMw = num(cap);
      const name = parts.find((p) => !/^\d[\d.,]*\s*(mw|kw|mwp|kwp)?$/i.test(p)) ?? null;
      if (name) r.site = name.replace(/\b(solar\s+)?(site|plant)\b\.?$/i, "").trim() || null;
    } else if (kv && /^(date|report date|dated)$/.test(key)) r.date = isoDate(value);
    else if (kv && /^weather/.test(key)) r.weather = nothing(value) ? null : value.replace(/\bweather\b/i, "").trim();
    else if (kv && /^(today|today gen|today generation|generation|total|total generation)$/.test(key)) r.todayKwh = num(value);
    else if (kv && /^(mtd|month|month to date)/.test(key)) r.mtdKwh = num(value);
    else if (kv && /^(insolation|inso|irradiation|irradiance)/.test(key)) r.insolation = num(value);
    else if (kv && /^grid/.test(key)) next = "grid";
    else if (kv && /^(plant trip|trip|plant failure|plant breakdown)/.test(key)) next = "plant";
    else if (kv && /^inverter (fault|issue|failure)/.test(key)) next = "inverter";
    else if (kv && /^string/.test(key)) next = "string";
    else if (kv && /^cycle\s*1/.test(key)) next = "cycle1";
    else if (kv && /^cycle\s*2/.test(key)) next = "cycle2";
    else if (kv && /^completion/.test(key)) r.cleaning.completion = nothing(value.replace(/%/g, "")) ? null : num(value);
    else if (slot && !kv && !/^(fault|breakdown|module cleaning|generation summary|cleaning)/i.test(line)) {
      // A description that carries on to the next line ("On condition 09:00 am").
      raw[slot].push(line);
      continue;
    } else if (kv && slot && !/^(fault|breakdown|module cleaning|generation summary)/.test(key)) {
      // "On condition: 09:00 am" style continuation.
      raw[slot].push(line);
      continue;
    }

    slot = next;
    if (next) raw[next].push(value);
  }

  const joined = (s: Exclude<Slot, null>) => {
    const parts = raw[s].map((p) => p.replace(/^(yes|haan|ha)\b[\s,.:;-]+(?=\S)/i, "")).filter((p) => !nothing(p));
    return parts.length ? parts.join(". ").replace(/\.\s*\./g, ".") : null;
  };
  r.faults = { grid: joined("grid"), plant: joined("plant"), inverter: joined("inverter"), string: joined("string") };
  r.cleaning.cycle1 = joined("cycle1");
  r.cleaning.cycle2 = joined("cycle2");
  r.outages = timeRanges([r.faults.grid, r.faults.plant].filter(Boolean).join(" "));
  r.inverters.sort((a, b) => a.no - b.no);
  return r;
}

// ---------------------------------------------------------------------------
// Putting the answers into the form's fields
// ---------------------------------------------------------------------------

export type FillResult = {
  values: PasteValues;
  /** Labels of the answers that were filled. */
  filled: string[];
  /** Things the person should check, in plain words. */
  notes: string[];
  /** True when a field that reloads the form (site, date) changed: reload, then fill again. */
  needsRefresh: boolean;
};

const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
const flat = (s: string) => words(s).join("");
const tag = (f: PasteField) => `${f.id ?? ""} ${f.label}`.toLowerCase();

function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

/** The option for a site name: "Thikariya" -> "Thikariya – Reengus" (small spelling differences allowed). */
function siteOption(options: Option[], site: string): Option | null {
  const want = words(site);
  if (!want.length) return null;
  const first = want[0]!;
  const scored = options
    .map((o) => {
      const have = [...words(o.label), ...words(o.value)];
      if (flat(o.label) === flat(site) || flat(o.value) === flat(site)) return { o, score: 0 };
      if (have.includes(first)) return { o, score: 1 };
      const close = Math.min(...have.map((w) => (w.length >= 4 ? distance(w, first) : 99)));
      return { o, score: close <= (first.length >= 7 ? 2 : 1) ? 1 + close : 99 };
    })
    .filter((s) => s.score < 99)
    .sort((a, b) => a.score - b.score);
  if (!scored.length || (scored[1] && scored[1].score === scored[0]!.score)) return null;
  return scored[0]!.o;
}

/** The option whose words best match: "Cloudy Sky" -> "Cloudy"; "Lightly cloudy" -> "Lightly Cloudy". */
function textOption(options: Option[], text: string): Option | null {
  const ignore = new Set(["sky", "weather", "day", "the", "and", "a"]);
  const want = words(text).filter((w) => !ignore.has(w));
  if (!want.length) return null;
  const exact = options.find((o) => flat(o.label) === want.join("") || flat(o.value) === want.join(""));
  if (exact) return exact;
  const scored = options
    .map((o) => {
      const have = words(`${o.label} ${o.value}`).filter((w) => !ignore.has(w));
      const hit = want.filter((w) => have.some((h) => h === w || h.startsWith(w) || w.startsWith(h))).length;
      return { o, hit, extra: new Set(have).size - hit };
    })
    .filter((s) => s.hit === want.length)
    .sort((a, b) => a.extra - b.extra);
  if (!scored.length || (scored[1] && scored[1].extra === scored[0]!.extra)) return null;
  return scored[0]!.o;
}

const isInput = (f: PasteField) => f.type !== "section" && f.type !== "sum" && !!f.id;

/**
 * Fills the form's answers from a parsed report. Only answers the report has
 * are changed; everything else stays as it was.
 */
export function fillFromReport(fields: PasteField[], current: PasteValues, report: ParsedReport): FillResult {
  const values: PasteValues = { ...current };
  const filled: string[] = [];
  const notes: string[] = [];
  let needsRefresh = false;
  const used = new Set<string>();

  const set = (f: PasteField, v: PasteValue) => {
    const id = f.id!;
    used.add(id);
    if (JSON.stringify(values[id] ?? "") !== JSON.stringify(v ?? "")) {
      if (f.refresh) needsRefresh = true;
      values[id] = v;
    }
    filled.push(f.label);
  };
  const inputs = fields.filter(isInput);
  const find = (types: string[], re: RegExp) => inputs.find((f) => !used.has(f.id!) && types.includes(f.type) && re.test(tag(f)));

  // Date
  const dateField = find(["date"], /date|day/) ?? inputs.find((f) => f.type === "date" && !used.has(f.id!));
  if (dateField && report.date) set(dateField, report.date);
  else if (dateField && !report.date) notes.push("Date: not found in the report");

  // Site
  const siteField = find(["select", "choice"], /site|plant/);
  if (siteField && report.site) {
    const o = siteOption(siteField.options ?? [], report.site);
    if (o) set(siteField, o.value);
    else notes.push(`${siteField.label}: "${report.site}" isn't one of the choices, please pick it`);
  } else if (siteField) notes.push(`${siteField.label}: not found in the report`);
  else if (report.site) {
    const textSite = find(["text"], /site|plant/);
    if (textSite) set(textSite, report.site);
  }

  // Inverters: number fields labelled INV-01, "Inverter 1", inv_01...
  const invField = (no: number, strings: boolean) =>
    inputs.find((f) => {
      if (f.type !== "number" || used.has(f.id!)) return false;
      const m = /inv(?:erter)?[\s_.-]*0*(\d{1,3})(?!\d)/i.exec(`${f.label} ${f.id}`);
      return !!m && Number(m[1]) === no && /string/i.test(tag(f)) === strings;
    });
  const missingInv: string[] = [];
  for (const inv of report.inverters) {
    const f = invField(inv.no, false);
    if (!f) {
      missingInv.push(`INV-${String(inv.no).padStart(2, "0")}`);
      continue;
    }
    set(f, inv.kwh);
    if (typeof f.max === "number" && inv.kwh > f.max) notes.push(`${f.label}: ${inv.kwh} is more than the form allows (${f.max})`);
    if (inv.strings !== null) {
      const s = invField(inv.no, true);
      if (s) set(s, inv.strings);
    }
  }
  const invFields = inputs.filter((f) => f.type === "number" && /inv(?:erter)?[\s_.-]*\d/i.test(`${f.label} ${f.id}`) && !/string/i.test(tag(f)));
  if (missingInv.length && invFields.length) notes.push(`The form has no box for ${missingInv.join(", ")}: check the site`);
  const emptyInv = invFields.filter((f) => !used.has(f.id!));
  if (invFields.length && report.inverters.length && emptyInv.length) notes.push(`Not in the report: ${emptyInv.map((f) => f.label).join(", ")}`);

  // Totals the form asks for directly (a "sum" field is worked out by the form itself).
  const today = find(["number"], /today|daily gen|total gen|generation \(|^\s*total/);
  if (today && report.todayKwh !== null) set(today, report.todayKwh);
  const mtd = find(["number"], /mtd|month/);
  if (mtd && report.mtdKwh !== null) set(mtd, report.mtdKwh);
  const inso = find(["number"], /insolation|inso|irradia/);
  if (inso && report.insolation !== null) set(inso, report.insolation);
  if (report.todayKwh !== null && report.inverters.length) {
    const total = report.inverters.reduce((s, x) => s + x.kwh, 0);
    if (Math.abs(total - report.todayKwh) > Math.max(1, report.todayKwh * 0.005))
      notes.push(`Inverters add up to ${round(total)} kWh but the report says Today ${round(report.todayKwh)} kWh`);
  }

  // Weather
  const weather = find(["select", "choice", "text"], /weather|sky/);
  if (weather && report.weather) {
    if (weather.type === "text") set(weather, report.weather);
    else {
      const o = textOption(weather.options ?? [], report.weather);
      if (o) set(weather, o.value);
      else notes.push(`${weather.label}: "${report.weather}" isn't one of the choices, please pick it`);
    }
  }

  // Failure: a choice like No / Grid failure / Plant failure, then times and reason.
  const { grid, plant, inverter, string } = report.faults;
  const failure = find(["choice", "select"], /fail|outage|trip|breakdown|fault/);
  if (failure) {
    const opts = failure.options ?? [];
    const pick = (re: RegExp) => opts.find((o) => re.test(`${o.value} ${o.label}`));
    const o = grid ? pick(/grid/i) : plant ? pick(/plant|trip/i) : pick(/^\s*(no|none)\b/i);
    if (o) set(failure, o.value);
    if (grid && plant) notes.push("The report has both a grid failure and a plant trip: the form takes one, both are in the reason");
  }
  const outages = inputs.find((f) => f.type === "timeranges" && !used.has(f.id!));
  if (outages && report.outages.length) set(outages, report.outages);
  else if (outages && (grid || plant)) {
    const said = [grid, plant].filter((t) => t && /\d/.test(t) && withoutTimes(t) !== t).join(". ");
    notes.push(`${outages.label}: no "from – to" times in the report${said ? ` (it says "${said.slice(0, 120)}")` : " (e.g. 09:54 to 10:14)"}, please add them`);
  }
  const reason = find(["textarea", "text"], /reason|cause|failure|trip/);
  // The times have their own boxes, so they stay out of the reason. A plain "supply off" (or no
  // reason at all) becomes the site's usual reason, as in the daily report sheet.
  const site = (siteField && chosenSite(siteField, values)) || siteKey(report.site);
  const gridWhy = grid ? reasonFor("grid", site, grid) : "";
  const plantWhy = plant ? reasonFor("plant", site, plant) : "";
  const why = [gridWhy && `Grid failure: ${gridWhy}`, plantWhy && `Plant trip: ${plantWhy}`].filter(Boolean).join(". ");
  if (reason && (grid || plant)) {
    if (why) set(reason, gridWhy && !plantWhy ? gridWhy : plantWhy && !gridWhy ? plantWhy : why);
    else notes.push(`${reason.label}: not in the report, please choose it`);
  }

  // Everything else goes in the remarks, so nothing from the report is lost.
  const remarksField = find(["textarea", "text"], /remark|note|comment/);
  const extra = [
    inverter && `Inverter fault: ${inverter}`,
    string && `String issue: ${string}`,
    !reason && why,
    report.cleaning.cycle1 && `Cleaning cycle 1: ${report.cleaning.cycle1}`,
    report.cleaning.cycle2 && `Cleaning cycle 2: ${report.cleaning.cycle2}`,
    report.cleaning.completion !== null && `Cleaning completion: ${report.cleaning.completion}%`,
  ].filter(Boolean) as string[];
  if (remarksField && extra.length) {
    const before = typeof values[remarksField.id!] === "string" ? (values[remarksField.id!] as string).trim() : "";
    set(remarksField, [before, ...extra.filter((e) => !before.includes(e))].filter(Boolean).join(". "));
  }

  return { values, filled, notes, needsRefresh };
}

// ---------------------------------------------------------------------------
// The format to copy
// ---------------------------------------------------------------------------

/**
 * The report's format with blanks, made for the site and date chosen in the form (its own
 * inverters), so someone new can copy it and fill it in. parseReport reads it back.
 */
export function reportFormat(fields: PasteField[], values: PasteValues): { text: string; weather: string[] } {
  const inputs = fields.filter(isInput);
  const choice = (re: RegExp) => inputs.find((f) => (f.type === "select" || f.type === "choice") && re.test(tag(f)));
  const site = choice(/site|plant/);
  const siteName = site?.options?.find((o) => o.value === values[site.id!])?.label ?? "____";
  const dateField = inputs.find((f) => f.type === "date");
  const iso = dateField ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(values[dateField.id!] ?? "")) : null;
  const numbers = inputs.flatMap((f) => {
    if (f.type !== "number" || /string/i.test(tag(f))) return [];
    const m = /inv(?:erter)?[\s_.-]*0*(\d{1,3})(?!\d)/i.exec(`${f.label} ${f.id}`);
    return m ? [Number(m[1])] : [];
  });
  const inverters = numbers.length ? [...new Set(numbers)].sort((a, b) => a - b) : [1, 2, 3];
  const text = [
    "📊 Daily Generation Report",
    `📍 Plant: ____ MW | ${siteName}`,
    `📅 Date: ${iso ? `${iso[3]}/${iso[2]}/${iso[1]}` : "DD/MM/YYYY"}`,
    "🌤️ Weather:- ____",
    "⚡ Generation Summary",
    "",
    "* Today:- ____ kWh",
    "* MTD:- ____ kWh",
    "",
    ...inverters.map((n) => `INV- ${String(n).padStart(2, "0")}:- ____ kWh / ____ String`),
    "",
    "⚠️ Fault / Breakdown",
    "",
    "* Grid Failure:- No",
    "* Plant Trip:- No",
    "* Inverter Fault:- No",
    "* String Issue:- No",
    "",
    "🧼 Module Cleaning Status",
    "",
    "* Cycle 1:- ____",
    "* Cycle 2:- ____",
    "* Completion: ____ %",
  ].join("\n");
  return { text, weather: (choice(/weather|sky/)?.options ?? []).map((o) => o.label) };
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}
