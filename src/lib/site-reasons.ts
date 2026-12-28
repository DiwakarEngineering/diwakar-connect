/**
 * The 12 sites and the outage reasons used in the "Remarks" column of the daily
 * report sheets (July to December 2026), for the daily generation form:
 *   - the site's usual grid reason is filled in by itself,
 *   - the others are offered in a list,
 *   - times never go into the reason (they have their own boxes).
 *
 * Self-contained on purpose: the phone app uses a copy of this file
 * (mobile/src/lib/site-reasons.ts, kept in step by `npm run sync-shared` in mobile/).
 */

export type SiteKey =
  | "sadas" | "suaap" | "bassi" | "budsu" | "jerthi" | "niwai"
  | "indo-ka-bas" | "ganeshgarh" | "budhwara" | "kadel" | "thikariya" | "bhojusar";

type SiteReasons = {
  /** How the site's name starts in any of the spellings in use. */
  match: RegExp;
  /** The substation the site's 33 kV line comes from, as written in the sheets ("" = just "GSS side"). */
  gss: string;
  grid?: string[];
  plant?: string[];
};

const SITES: Record<SiteKey, SiteReasons> = {
  sadas: { match: /^sadas/, gss: "", grid: ["Due to 132 kV Ajoliya Ka Khera GSS maintenance work"] },
  suaap: {
    match: /^(suaa?p|swaa?p)/,
    gss: "Suaap",
    grid: ["Due to 33 kV grid outage from Suaap GSS side & 132 kV grid outage from Aau GSS side", "Due to 132 kV line fault at Aau GSS"],
  },
  bassi: { match: /^bassi/, gss: "", grid: ["Due to 33 kV grid outage from Jalpali GSS side", "Due to 132 kV Jalpali GSS maintenance work", "Due to GSS side VCB tripping caused by an earth fault"] },
  budsu: { match: /^bud[sh]?su/, gss: "Makrana", grid: ["Due to maintenance work at Makrana GSS"] },
  jerthi: { match: /^jerth?i/, gss: "", plant: ["Due to plant side 33 kV CT burnt"] },
  niwai: { match: /^niwai/, gss: "", grid: ["Due to maintenance work at Niwai GSS"] },
  "indo-ka-bas": { match: /^indo ?ka ?bas/, gss: "", grid: ["Due to 220 kV Aau GSS transmission line fault"] },
  ganeshgarh: { match: /^ganesh ?garh/, gss: "" },
  budhwara: { match: /^budh?wara/, gss: "Sardhana", grid: ["Due to VCB tripping at Budhwara GSS"], plant: ["Due to plant side VCB tripping caused by PT fuse failure"] },
  kadel: { match: /^kadel/, gss: "", grid: ["Due to 33 kV grid outage from Pushkar GSS side", "Due to maintenance work at Kadel GSS"] },
  thikariya: { match: /^th?ik[a-z]*ya/, gss: "Reengus", grid: ["Due to maintenance work at RIICO GSS"], plant: ["Due to OSR alarm", "Due to OLTC work by the transformer engineer"] },
  bhojusar: { match: /^bho?jusar/, gss: "Parbhatnagar", grid: ["Due to 33 kV grid outage from Rajiyasar GSS side", "Due to 33 kV maintenance work at Parbhatnagar GSS", "Due to GSS side main VCB shutdown and tripping"] },
};

const GRID_REASONS = [
  "Due to GSS side VCB tripping",
  "Due to GSS side fuse burnt",
  "Due to maintenance work from GSS side",
  "Due to 33 kV line maintenance work",
  "Due to 33 kV transmission line fault",
  "Due to earth fault from GSS side",
  "Due to under / over voltage from GSS side",
];
const PLANT_REASONS = [
  "Due to plant side VCB tripping",
  "Due to earth fault alarm",
  "Due to plant side DO fuse burnt",
  "Due to plant side HT cable termination kit fault",
  "Due to plant side LA (lightning arrester) fault",
  "Due to transformer fault at plant side",
  "Due to inverter ground fault",
  "Due to maintenance work at plant side",
];

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** "Thikariya – Reengus", "thikriya", "Thikariya, 4.45 MW" -> "thikariya". */
export function siteKey(text: string | null | undefined): SiteKey | null {
  const t = plain(text ?? "").replace(/^(site|plant) /, "");
  if (!t) return null;
  for (const key of Object.keys(SITES) as SiteKey[]) if (SITES[key].match.test(t)) return key;
  return null;
}

/** What the sheet nearly always says for a grid failure at this site. */
export function usualGridReason(site: SiteKey | null): string {
  const gss = site ? SITES[site].gss : "";
  return `Due to 33 kV grid outage from ${gss ? `${gss} ` : ""}GSS side`;
}

export function reasonChoices(site: SiteKey | null, kind: "grid" | "plant"): string[] {
  const own = site ? (SITES[site][kind] ?? []) : [];
  return [...new Set(kind === "grid" ? [usualGridReason(site), ...own, ...GRID_REASONS] : [...own, ...PLANT_REASONS])];
}

const isUsual = (text: string) => text === usualGridReason(null) || (Object.keys(SITES) as SiteKey[]).some((s) => usualGridReason(s) === text);

const CLOCK = String.raw`\d{1,2}(?:[:.]\d{2}\s*(?:am|pm|hrs?)?|\s*(?:am|pm))(?![\d])`;
const RANGE = new RegExp(String.raw`(?:\b(?:from|between)\s+)?(?:${CLOCK}|\b\d{3,4})\s*(?:to|till|until|and|–|—|-)\s*(?:${CLOCK}|\d{3,4}\b(?!\s*kv))`, "gi");
const SINGLE = new RegExp(String.raw`(?:\b(?:from|at|till|until|since)\s+)?\b${CLOCK}`, "gi");
const LENGTH = /(?:\b(?:total|for)\s+)?(?:\btime\s*[:=-]*\s*)?\b(?:\d+\s*(?:hours?|hrs?|h)\b(?:\s*(?:and\s*)?\d+\s*(?:minutes?|mins?|m)\b)?|\d+\s*(?:minutes?|mins?|m)\b)/gi;

/** The reason without any times or durations: "14:07 to 14:25 (18 min), DO fuse burnt" -> "DO fuse burnt". */
export function withoutTimes(text: string): string {
  let t = ` ${text} `.replace(RANGE, " ").replace(SINGLE, " ").replace(LENGTH, " ").replace(/\b(?:on|off) condition\b/gi, " ")
    // "Grid Failure = 18 M (Due to ...)", copied from the sheet.
    .replace(/^\s*(?:grid failure|plant (?:trip|failure)|total shutdown)\s*=/i, " ");
  t = t.replace(/\(\s*[,;:&.\s-]*\)|\[\s*\]/g, " ").replace(/\s+([,.;:)])/g, "$1").replace(/\(\s+/g, "(").replace(/([,;:.])(?:\s*[,;:.])+/g, "$1").replace(/\s+/g, " ");
  // Joining words and punctuation left over at either end.
  for (let before = ""; before !== t; ) {
    before = t;
    t = t.trim().replace(/^(?:[,.;:=&|/–—-]+|(?:yes|from|and|to|at|time|total)\b(?!\s+(?:gss|plant)))\s*/i, "").replace(/\s*(?:[,;:=&|/–—-]+|\b(?:from|and|to|at|for|time|total|till))$/i, "");
  }
  if (/^\(.*\)$/.test(t) && !/[()]/.test(t.slice(1, -1))) t = t.slice(1, -1).trim();
  if (!/[a-z]/i.test(t)) return "";
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const GENERIC = new Set("a the to of due is from at side gss grid supply power line light 33 33kv kv outage off cut fail failed failure gone no not available se ki ka band ho gayi gaya hone ke karan by".split(" "));

/**
 * The reason for the form from what a technician wrote: without times, and in the sheet's own
 * words when it only says that the grid was off ("33 kV supply off") or gives no reason at all.
 */
export function reasonFor(kind: "grid" | "plant", site: SiteKey | null, written: string | null | undefined): string {
  const text = withoutTimes(written ?? "");
  if (kind === "plant") return text;
  const known = new Set(plain(usualGridReason(site)).split(" "));
  return plain(text).split(" ").every((w) => !w || GENERIC.has(w) || known.has(w)) ? usualGridReason(site) : text;
}

type Field = { type: string; id?: string; label: string; options?: { value: string; label: string }[] };
type Values = Record<string, unknown>;
const tag = (f: Field) => `${f.id ?? ""} ${f.label}`.toLowerCase();

/** The parts of the daily generation form that belong together; null for any other form. */
export function failureFields(fields: Field[]) {
  const site = fields.find((f) => (f.type === "select" || f.type === "choice") && /site|plant/.test(tag(f)) && (f.options ?? []).some((o) => siteKey(o.label)));
  const failure = fields.find((f) => (f.type === "select" || f.type === "choice") && f !== site && /fail|outage|trip|breakdown|fault/.test(tag(f)));
  const reason = fields.find((f) => (f.type === "textarea" || f.type === "text") && /reason|cause/.test(tag(f)));
  return site?.id && failure?.id && reason?.id ? { site, failure, reason, siteId: site.id, failureId: failure.id, reasonId: reason.id } : null;
}

export function chosenSite(field: Field, values: Values): SiteKey | null {
  const v = values[field.id ?? ""];
  if (typeof v !== "string" || !v) return null;
  return siteKey(field.options?.find((o) => o.value === v)?.label) ?? siteKey(v);
}

export function failureKind(field: Field, values: Values): "grid" | "plant" | null {
  const v = values[field.id ?? ""];
  if (typeof v !== "string" || !v) return null;
  const text = `${v} ${field.options?.find((o) => o.value === v)?.label ?? ""}`;
  if (/grid/i.test(text)) return "grid";
  return /plant|trip/i.test(text) ? "plant" : null;
}

/** The list to offer under the reason box; null when there's nothing to choose. */
export function reasonList(fields: Field[], values: Values, fieldId: string): string[] | null {
  const f = failureFields(fields);
  if (!f || f.reasonId !== fieldId) return null;
  const kind = failureKind(f.failure, values);
  return kind ? reasonChoices(chosenSite(f.site, values), kind) : null;
}

/**
 * After the site or the failure was changed: puts in the site's usual reason for a grid failure,
 * and takes it out again when it no longer fits. A reason someone wrote or chose is never touched.
 */
export function withUsualReason<V extends Values>(fields: Field[], values: V, changedId: string): V {
  const f = failureFields(fields);
  if (!f || (changedId !== f.siteId && changedId !== f.failureId)) return values;
  const now = typeof values[f.reasonId] === "string" ? (values[f.reasonId] as string).trim() : "";
  if (now && !isUsual(now)) return values;
  const next = failureKind(f.failure, values) === "grid" ? usualGridReason(chosenSite(f.site, values)) : "";
  return next === now ? values : { ...values, [f.reasonId]: next };
}
