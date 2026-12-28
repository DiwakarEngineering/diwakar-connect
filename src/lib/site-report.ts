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
export type FormReading = { date: string; day: SiteDay | null; insolation: { site: SiteKey; value: number | null }[] };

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
  return {
    date,
    day: {
      site,
      kwh: Math.round(inverters.reduce((s, f) => s + Math.max(0, numeric(val(f)) ?? 0), 0) * 100) / 100,
      weather: label(pick(["select", "choice", "text"], /weather|sky/)),
      failure,
      minutes: failure ? outageMinutes(val(inputs.find((f) => f.type === "timeranges"))) : 0,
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
    const what = both ? "Total Shutdown" : day.failure === "grid" ? "Grid Failure" : "Plant Trip";
    const why = both ? `Grid: ${both[1]}; Plant: ${both[2]}` : (day.reason ?? (day.failure === "grid" ? usualGridReason(day.site) : null));
    parts.push(`${what}${day.minutes ? ` = ${duration(day.minutes)}` : ""}${why ? ` (${why})` : ""}`);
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

/** The report for one day. Sites that haven't reported are shown as "Pending" and have no rank. */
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
      return [String(i + 1), s.name, fixed(s.dcKwp), fixed(s.acKw), "Pending", "–", "–", "–", "–", "–", "–", "–", "Report not received"];
    }
    const sy = day.kwh / s.dcKwp;
    const rank = rankOf(sy);
    const sun = insolation.get(s.key) ?? 0;
    const wrongSun = sun > MAX_INSOLATION;
    rowTones.push(rank <= 4 ? "good" : rank <= 8 ? "warn" : "bad");
    if (wrongSun) flags.push([i, 10], [i, 11], [i, 12]);
    return [
      String(i + 1), s.name, fixed(s.dcKwp), fixed(s.acKw), fixed(day.kwh), sy.toFixed(2), String(rank),
      rank <= 4 ? "Good" : rank <= 8 ? "Average" : "Below average",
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
  const sy = dc ? kwh / dc : 0;
  rowTones.push("total");
  rows.push(["", complete ? "All sites" : `${inSites.length} of ${REPORT_SITES.length} sites`, fixed(dc), fixed(ac), fixed(kwh), sy.toFixed(2), "", "", percent(dc ? (kwh / (dc * 24)) * 100 : 0), percent(ac ? (kwh / (ac * 24)) * 100 : 0), "", "", ""]);

  const best = [...yields].sort((a, b) => b.sy - a.sy)[0];
  const day = new Date(`${date}T00:00:00Z`);
  const long = day.toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric", timeZone: "UTC" });
  const weekday = day.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const summary = [
    { label: "Actual generation", value: `${fixed(kwh)} kWh` },
    { label: "Specific yield", value: `${sy.toFixed(2)} kWh/kWp` },
    { label: "Highest yield", value: best?.site.name ?? "–" },
  ];
  return {
    complete,
    text: `Solar Generation Report for All ${REPORT_SITES.length} Sites · ${long}`,
    card: {
      type: "table",
      style: "report",
      title: `Solar Generation Report for All ${REPORT_SITES.length} Sites`,
      subtitle: `${long} · ${weekday}`,
      summary,
      columns: [
        { header: "No.", align: "center" }, { header: "Plant name", bold: true },
        { header: "DC capacity (kWp)", align: "right" }, { header: "AC capacity (kW)", align: "right" },
        { header: "Generation (kWh)", align: "right", bold: true }, { header: "Specific yield (kWh/kWp)", align: "right" },
        { header: "Rank", align: "center", bold: true }, { header: "Performance", align: "center", bold: true },
        { header: "DC CUF (%)", align: "right" }, { header: "AC CUF (%)", align: "right" },
        { header: "Insolation (kWh/m²)", align: "right" }, { header: "PR (%)", align: "right" }, { header: "Remarks" },
      ],
      rows,
      rowTones,
      flags,
      tones: { Good: "good", Average: "warn", "Below average": "bad", Pending: "warn" },
      footer: "Rank is by specific yield (daily generation / DC capacity): 1–4 Good, 5–8 Average, 9–12 Below average. PR = specific yield / insolation; CUF uses 24 hours. A dash means no insolation reading.",
    },
  };
}
