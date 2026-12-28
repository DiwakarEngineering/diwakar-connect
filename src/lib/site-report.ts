/**
 * The all-sites daily performance report, worked out from the daily generation
 * and insolation forms filled in Connect. Same sums as the Google Sheet's Apps
 * Script (createDailyGenerationReport); layout as in the O&M team's report.
 */
import type { TableCard } from "@/lib/validation";
import { failureKind, siteKey, usualGridReason, withoutTimes, type SiteKey } from "@/lib/site-reasons";

/** The site master: names, order and capacities as in the sheet. */
export const REPORT_SITES: { key: SiteKey; name: string; dcKwp: number; acKw: number }[] = [
  { key: "sadas", name: "Sadas - Chittorgarh", dcKwp: 2903, acKw: 2065 },
  { key: "suaap", name: "Suaap - Phalodi", dcKwp: 3305, acKw: 2700 },
  { key: "bassi", name: "Bassi - Sikar", dcKwp: 4418, acKw: 3300 },
  { key: "budsu", name: "Budsu - Kuchaman", dcKwp: 2438, acKw: 1925 },
  { key: "jerthi", name: "Jerthi - Sikar", dcKwp: 3361, acKw: 2750 },
  { key: "niwai", name: "Niwai - Tonk", dcKwp: 2640, acKw: 2200 },
  { key: "indo-ka-bas", name: "Indo Ka Bas - Phalodi", dcKwp: 3274, acKw: 2475 },
  { key: "ganeshgarh", name: "Ganeshgarh - Sri Ganganagar", dcKwp: 3272, acKw: 2475 },
  { key: "budhwara", name: "Budhwara - Pisangan", dcKwp: 4340, acKw: 3300 },
  { key: "kadel", name: "Kadel - Pushkar", dcKwp: 3124, acKw: 2475 },
  { key: "thikariya", name: "Thikariya - Reengus", dcKwp: 4473, acKw: 3300 },
  { key: "bhojusar", name: "Bhojusar - Bikaner", dcKwp: 3280, acKw: 2475 },
];
/** Each inverter's DC load in kW (INV-01 first), from the sites' sheets. */
export const INVERTER_KW: Record<SiteKey, number[]> = {
  sadas: [415.8, 415.8, 415.8, 415.8, 415.8, 414.15, 414.15],
  suaap: [368.16, 369.6, 323.4, 368.16, 368.16, 368.16, 368.16, 368.16, 352.82],
  bassi: [368.16, 368.16, 352.82, 368.16, 352.82, 383.5, 383.5, 383.5, 368.16, 352.82, 368.16, 368.16],
  budsu: [337.48, 352.82, 352.82, 368.16, 337.48, 337.48, 352.82],
  jerthi: [365.04, 349.83, 349.83, 349.83, 349.83, 349.83, 349.83, 349.83, 349.83, 365.04],
  niwai: [366.24, 167.86, 213.64, 366.24, 381.5, 381.5, 381.5, 381.5],
  "indo-ka-bas": [366.26, 366.33, 352.04, 367.64, 367.57, 368.16, 368.16, 351.05, 366.98],
  ganeshgarh: [364.56, 364.56, 355.88, 364.56, 364.56, 364.56, 364.56, 364.56, 364.56],
  budhwara: [364.56, 364.56, 364.56, 347.2, 364.56, 364.56, 364.56, 364.56, 347.2, 364.56, 364.56, 364.56],
  kadel: [329.84, 347.2, 347.2, 347.2, 347.2, 347.2, 347.2, 347.2, 364.56],
  thikariya: [384.375, 385, 385, 381.92, 381.92, 381.92, 381.92, 335.72, 381.92, 381.92, 336.06, 355.345],
  bhojusar: [381.92, 364.56, 381.92, 347.2, 347.2, 364.56, 364.56, 347.2, 364.56],
};
/** Below this share of the site's best inverter (per kW), an inverter needs checking. */
const CHECK_BELOW = 0.85;
/** More than the sun can give in a day (kWh/m²): a wrong reading. */
const MAX_INSOLATION = 10;

export type SiteDay = {
  site: SiteKey;
  kwh: number;
  weather: string | null;
  failure: "grid" | "plant" | null;
  minutes: number;
  reason: string | null;
  remarks: string | null;
};
export type FormReading = { date: string; day: SiteDay | null; insolation: { site: SiteKey; value: number | null }[]; inverters?: { no: number; kwh: number }[]; outages?: string[] };

type Field = { type: string; id?: string; label: string; options?: { value: string; label: string }[] };
type Values = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const numeric = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Minutes without power in the sheet's day (07:00 to 19:00); overlapping times count once. */
export function outageMinutes(ranges: unknown): number {
  if (!Array.isArray(ranges)) return 0;
  const at = (t: unknown) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t ?? ""));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const spans = ranges
    .map((r: { from?: unknown; to?: unknown }) => [at(r?.from), at(r?.to)] as const)
    .filter((s): s is readonly [number, number] => s[0] !== null && s[1] !== null)
    .map(([a, b]) => [Math.max(a, 7 * 60), Math.min(b, 19 * 60)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = 0;
  for (const [a, b] of spans) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total;
}

/**
 * What a filled form means for the report. The fields come from the other app, so answers are
 * found by type and label, as when a pasted report is filled in. Null for any other form.
 */
export function readSiteForm(fields: Field[], values: Values): FormReading | null {
  const tag = (f: Field) => `${f.id ?? ""} ${f.label}`.toLowerCase();
  const inputs = fields.filter((f) => f.id && f.type !== "section" && f.type !== "sum");
  const val = (f: Field | undefined) => (f ? values[f.id!] : undefined);
  const date = str(val(inputs.find((f) => f.type === "date")));
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const label = (f: Field | undefined) => {
    const v = str(val(f));
    return v ? (f!.options?.find((o) => o.value === v)?.label ?? v) : null;
  };
  const pick = (types: string[], re: RegExp) => inputs.find((f) => types.includes(f.type) && re.test(tag(f)));

  const numbers = inputs.filter((f) => f.type === "number");
  const siteField = inputs.find((f) => ["select", "choice", "text"].includes(f.type) && /site|plant/.test(tag(f)) && siteKey(label(f)));
  const site = siteKey(label(siteField)) ?? (siteField ? siteKey(str(val(siteField))) : null);
  const inverters = numbers.filter((f) => /inv(?:erter)?[\s_.-]*\d/i.test(`${f.label} ${f.id}`) && !/string/.test(tag(f)));

  if (!site) {
    // One form for every site's insolation: a number box named after each site.
    const insolation = numbers.flatMap((f) => {
      const s = siteKey(f.label) ?? siteKey(f.id);
      return s ? [{ site: s, value: numeric(val(f)) }] : [];
    });
    return insolation.length ? { date, day: null, insolation } : null;
  }
  const sun = numbers.find((f) => /inso|irradi|pyrano/.test(tag(f)));
  const insolation = sun ? [{ site, value: numeric(val(sun)) }] : [];
  if (!inverters.length) return insolation.length ? { date, day: null, insolation } : null;

  const failureField = inputs.find((f) => ["choice", "select"].includes(f.type) && f !== siteField && /fail|outage|trip|breakdown|fault/.test(tag(f)));
  const failure = failureField ? failureKind(failureField, values) : null;
  const reason = failure ? str(val(pick(["textarea", "text"], /reason|cause/))) : null;
  const ranges = failure ? val(inputs.find((f) => f.type === "timeranges")) : null;
  return {
    date,
    inverters: inverters.map((f, i) => ({ no: Number(/inv(?:erter)?[\s_.-]*(\d+)/i.exec(`${f.label} ${f.id}`)?.[1] ?? i + 1), kwh: Math.max(0, numeric(val(f)) ?? 0) })),
    outages: Array.isArray(ranges) ? ranges.filter((t) => t?.from && t?.to).map((t) => `${t.from}–${t.to}`) : [],
    day: {
      site,
      kwh: Math.round(inverters.reduce((s, f) => s + Math.max(0, numeric(val(f)) ?? 0), 0) * 100) / 100,
      weather: label(pick(["select", "choice", "text"], /weather|sky/)),
      failure,
      minutes: outageMinutes(ranges),
      reason: reason ? withoutTimes(reason) || null : null,
      remarks: str(val(pick(["textarea", "text"], /remark|note|comment/))),
    },
    // An empty box in the generation form doesn't wipe a reading from the insolation form.
    insolation: insolation.filter((i) => i.value !== null),
  };
}

const duration = (minutes: number) => [minutes >= 60 && `${Math.floor(minutes / 60)} H`, (minutes % 60 || !minutes) && `${minutes % 60} M`].filter(Boolean).join(" ");

/** "OK, Fully Cloudy Weather, Grid Failure = 1 H 25 M (Due to 33 kV grid outage from GSS side)" */
export function remarksText(day: SiteDay): string {
  const parts = ["OK"];
  if (day.weather) parts.push(/weather/i.test(day.weather) ? day.weather : `${day.weather} Weather`);
  if (day.failure) {
    const both = /^Grid failure: ([\s\S]+)\. Plant trip: ([\s\S]+)$/i.exec(day.reason ?? "");
    const time = day.minutes ? ` = ${duration(day.minutes)}` : "";
    if (both) {
      // One list of times for both: how long each took isn't known, only the total.
      parts.push(`Total Shutdown${time}`, `Grid Failure (${both[1]})`, `Plant Trip (${both[2]})`);
    } else {
      const why = day.reason ?? (day.failure === "grid" ? usualGridReason(day.site) : null);
      parts.push(`${day.failure === "grid" ? "Grid Failure" : "Plant Trip"}${time}${why ? ` (${why})` : ""}`);
    }
  }
  // Module cleaning isn't part of this report.
  const other = (day.remarks ?? "").split(/\.\s+|\n/).map((s) => s.trim().replace(/\.$/, "")).filter((s) => s && !/^cleaning (cycle|completion)/i.test(s));
  if (other.length) parts.push(other.join(". "));
  const text = parts.join(", ");
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

const fixed = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = (n: number) => `${n.toFixed(2)}%`;
export const reportKey = (date: string) => `sites-daily-${date}`;
const longDate = (date: string) => {
  const day = new Date(`${date}T00:00:00Z`);
  return {
    long: day.toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric", timeZone: "UTC" }),
    weekday: day.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }),
  };
};

/**
 * One site's own report, posted with its entry: each inverter's generation per kW against the
 * site's best one, as in the site's sheet (calculateValues). Null when it isn't a site's readings.
 */
export function buildSiteCard(reading: FormReading | null): { text: string; card: TableCard } | null {
  const { day, inverters, date, outages = [] } = reading ?? {};
  if (!day || !inverters?.length || !date) return null;
  const site = REPORT_SITES.find((s) => s.key === day.site)!;
  const perKw = inverters.map(({ no, kwh }) => {
    const kw = INVERTER_KW[day.site][no - 1];
    return kw ? kwh / kw : null;
  });
  const best = Math.max(0, ...perKw.map((v) => v ?? 0));
  let toCheck = 0;
  const rowTones: NonNullable<TableCard["rowTones"]> = [];
  const rows = inverters.map(({ no, kwh }, i) => {
    const name = `INV-${String(no).padStart(2, "0")}`;
    const v = perKw[i]!;
    if (v === null) {
      rowTones.push(null);
      return [name, fixed(kwh), "–", "–", "–"];
    }
    const share = best > 0 ? v / best : 0;
    const check = share < CHECK_BELOW;
    if (check) toCheck++;
    rowTones.push(check ? "bad" : "good");
    return [name, fixed(kwh), v.toFixed(2), percent(share * 100), check ? "Need to Check" : "OK"];
  });
  rows.push(["Total", fixed(day.kwh), "", "", ""]);
  rowTones.push("total");
  const { long, weekday } = longDate(date);
  const outage = day.failure ? `${day.failure === "grid" ? "Grid" : "Plant"}${day.minutes ? `, ${duration(day.minutes)}` : ""}` : "None";
  const notes = `${outages.length ? `Outage times: ${outages.join(", ")}. ` : ""}Remarks: ${remarksText(day)}`;
  return {
    text: `${site.name} · ${long} · ${fixed(day.kwh)} kWh${toCheck ? ` · ${toCheck} ${toCheck === 1 ? "inverter needs" : "inverters need"} checking` : ""}`,
    card: {
      type: "table",
      style: "report",
      title: `${site.name}: Daily Generation Report`,
      subtitle: `${long} · ${weekday}`,
      summary: [
        { label: "Total generation", value: `${fixed(day.kwh)} kWh` },
        { label: "Specific yield", value: `${(day.kwh / site.dcKwp).toFixed(2)} kWh/kWp` },
        { label: "Grid / plant failure", value: outage },
        { label: "Inverters to check", value: toCheck ? `${toCheck} of ${inverters.length}` : "None" },
      ],
      columns: [
        { header: "Inverter", bold: true }, { header: "Gen. (kWh)", align: "right", bold: true },
        { header: "Gen. per kW", align: "right" }, { header: "Gen. in %", align: "right" }, { header: "Remarks", align: "center", bold: true },
      ],
      rows,
      rowTones,
      tones: { OK: "good", "Need to Check": "bad" },
      footer: notes.length > 300 ? `${notes.slice(0, 297)}...` : notes,
    },
  };
}

/** The report's colour bands, by daily yield (kWh/kWp, unrounded). */
const BANDS = [
  { tone: "good", label: "GREEN", title: "Good performance", range: "2.00 or higher", from: 2 },
  { tone: "warn", label: "YELLOW", title: "Needs monitoring", range: "1.00 to < 2.00", from: 1 },
  { tone: "bad", label: "RED", title: "Critical - Immediate action", range: "< 1.00", from: -Infinity },
] as const;
const bandOf = (sy: number) => BANDS.find((b) => sy >= b.from)!.tone;

/** The report for one day, laid out as the O&M team's PDF. Sites that haven't reported are "Pending", without a rank. */
export function buildSiteReport(date: string, days: SiteDay[], insolation: Map<SiteKey, number>): { complete: boolean; text: string; card: TableCard } {
  const bySite = new Map(days.map((d) => [d.site, d]));
  const yields = REPORT_SITES.flatMap((s) => (bySite.has(s.key) ? [{ site: s, sy: bySite.get(s.key)!.kwh / s.dcKwp }] : []));
  const rankOf = (sy: number) => 1 + yields.filter((y) => y.sy > sy).length;
  const rowTones: NonNullable<TableCard["rowTones"]> = [];
  const flags: NonNullable<TableCard["flags"]> = [];

  const rows = REPORT_SITES.map((s, i) => {
    const day = bySite.get(s.key);
    if (!day) {
      rowTones.push(null);
      return [String(i + 1), s.name, fixed(s.dcKwp), fixed(s.acKw), "Pending", "–", "–", "–", "–", "–", "–", "Report not received"];
    }
    const sy = day.kwh / s.dcKwp;
    const sun = insolation.get(s.key) ?? 0;
    const wrongSun = sun > MAX_INSOLATION;
    rowTones.push(bandOf(sy));
    if (wrongSun) flags.push([i, 9], [i, 10], [i, 11]);
    return [
      String(i + 1), s.name, fixed(s.dcKwp), fixed(s.acKw), fixed(day.kwh), sy.toFixed(2), String(rankOf(sy)),
      percent((day.kwh / (s.dcKwp * 24)) * 100), percent((day.kwh / (s.acKw * 24)) * 100),
      sun > 0 ? sun.toFixed(2) : "–", sun > 0 ? percent((sy / sun) * 100) : "–",
      `${wrongSun ? "Check insolation. " : ""}${remarksText(day)}`,
    ];
  });

  // The totals are for the sites that have reported, so a missing site doesn't pull the yield down.
  const inSites = yields.map((y) => y.site);
  const kwh = days.reduce((s, d) => s + d.kwh, 0);
  const dc = inSites.reduce((s, x) => s + x.dcKwp, 0);
  const ac = inSites.reduce((s, x) => s + x.acKw, 0);
  const complete = inSites.length === REPORT_SITES.length;
  const siteCount = complete ? String(REPORT_SITES.length) : `${inSites.length} of ${REPORT_SITES.length}`;
  const sy = dc ? kwh / dc : 0;
  rowTones.push("total");
  rows.push(["", complete ? "All sites" : `${siteCount} sites`, fixed(dc), fixed(ac), fixed(kwh), sy.toFixed(2), "", percent(dc ? (kwh / (dc * 24)) * 100 : 0), percent(ac ? (kwh / (ac * 24)) * 100 : 0), "", "", ""]);

  const best = [...yields].sort((a, b) => b.sy - a.sy)[0];
  const { long } = longDate(date);
  const title = "Solar Daily Generation Performance Report";
  const missing = REPORT_SITES.filter((s) => !bySite.has(s.key)).map((s) => s.name.split(" - ")[0]);
  return {
    complete,
    text: `${title} · ${long}${complete ? "" : ` · ${siteCount} sites. Not received: ${missing.join(", ")}`}`,
    card: {
      type: "table",
      style: "report",
      title,
      subtitle: long,
      summary: [
        { label: "Sites", value: siteCount },
        { label: "Generation", value: `${fixed(kwh)} kWh` },
        { label: "Daily yield", value: `${sy.toFixed(2)} kWh/kWp` },
        { label: "Highest yield", value: best ? `${best.site.name} (${best.sy.toFixed(2)} kWh/kWp)` : "–" },
      ],
      bands: BANDS.map(({ tone, label, title, range }) => ({
        tone, label, title, range,
        items: yields.filter((y) => bandOf(y.sy) === tone).map((y) => ({ name: y.site.name, value: y.sy.toFixed(2) })),
      })),
      columns: [
        { header: "No.", align: "center" }, { header: "Plant name", bold: true },
        { header: "DC capacity (kWp)", align: "center" }, { header: "AC capacity (kW)", align: "center" },
        { header: "Generation (kWh)", align: "center", bold: true }, { header: "Daily yield (kWh/kWp)", align: "center" },
        { header: "Rank", align: "center", bold: true }, { header: "DC CUF (%)", align: "center" }, { header: "AC CUF (%)", align: "center" },
        { header: "Insolation (kWh/m²)", align: "center" }, { header: "PR (%)", align: "center" }, { header: "Remarks" },
      ],
      rows,
      rowTones,
      flags,
      tones: { Pending: "warn" },
      footer: "Colour bands and ranks use unrounded daily yield (kWh/kWp). Rank 1 is highest. CUF uses 24 hours. A dash indicates unavailable data.",
    },
  };
}
