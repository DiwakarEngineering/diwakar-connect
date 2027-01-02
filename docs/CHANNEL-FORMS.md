# Channel forms and live report cards (Diwakar Suite ↔ Connect)

This is the contract between **Diwakar Connect** and **Diwakar Suite** (or any
other company app) for two things:

1. **Channel forms.** A member opens a form from a team channel (the "Fill …"
   bar above the messages, or the **+** menu, on the website and the phone app).
   The Suite supplies the fields, saves the answers, does the calculations, and
   tells Connect what to post. The post appears in the channel as the member's
   own message, with the Suite's table card.
2. **Report cards that update in place.** The Suite posts a report (for example
   the all-sites daily generation report) through an incoming webhook with a
   `key`. Posting again with the same key updates that card instead of adding
   a new one, so sites that report late fill in the same report.

The Suite saves each entry and does the per-inverter checks. Connect works out one
thing itself: the all-sites daily performance report (section 11). Connect also
keeps each entry's answers next to its post, only so that a mistake can be
corrected **in Connect** (section 10); the Suite's record is replaced each time.

```
Technician (Connect, web or phone)
   │  Fill "Daily generation"
   ▼
Connect server ──form.open──▶ Suite: "these are the fields" (12 inverters for Bassi)
               ──form.submit─▶ Suite: saves, calculates, answers { text, card, mentions }
   │
   ▼
#Technicians Daily Report   ← the technician's post + the result card (INV-04 "Need to Check")

Suite (when all sites + insolation are in, or at the cut-off time)
   └─ POST /api/hooks/<id>  { card, key: "daily-report-2026-12-09" }
         ▼
#All Sites Daily Generations ← the all-sites report, updated in place as sites arrive
```

---

## 1. Setting it up

**In Connect** (team owner or administrator):

1. Teams → the channel's **⋯** menu → **Forms** → name (e.g. *Daily generation*),
   short description, and the Suite's form address (`https://…`) → **Add form**.
2. Copy the **Form ID** and the **Signing secret** (shown once) into the Suite.
3. Click **Test the form**: Connect opens the form exactly as a member would.
4. For the report channel: the channel's **⋯** menu → **Incoming webhooks** →
   create one named *Diwakar Suite* and copy its address and secret into the Suite.

Optional server setting: `APP_FORMS_ALLOWED_HOSTS=suite.diwakarsolar.com`
(comma-separated). When it is set, forms may only call those hosts.

**In the database:** apply `supabase/migrations/20261210000100_channel_forms.sql`.

---

## 2. Requests Connect sends to the Suite

One endpoint per form. Connect always `POST`s JSON:

```json
{
  "event": "form.open",
  "form": { "id": "b3710736-…", "name": "Daily generation" },
  "channel": { "conversationId": "…", "name": "Technicians Daily Report", "team": "Technicians Daily Report" },
  "user": { "id": "…", "email": "technician@diwakarsolar.com", "name": "Mukesh Kumar Kajala" },
  "values": { "date": "2026-12-09", "site": "bassi" },
  "sentAt": "2026-12-09T05:31:12.000Z"
}
```

- `event` is `form.open` (send the fields) or `form.submit` (save the answers).
- `values` is empty when the form first opens. It holds the current answers when
  a field marked `refresh` changes, and all answers on submit.
- `user` is the signed-in member as Connect knows them: match them to a Suite
  user by **email**.

### Headers and signature: always verify them

| Header | Value |
| --- | --- |
| `X-Connect-Event` | `form.open` or `form.submit` |
| `X-Connect-Form` | the form ID |
| `X-Connect-Timestamp` | Unix seconds |
| `X-Connect-Signature` | `v1=` + hex HMAC-SHA256 of `"<timestamp>.<raw body>"` with the signing secret |

Reject the request when the signature doesn't match, or when the timestamp is
more than 5 minutes old. Answer `401` then: Connect tells the owner the secret
may not match.

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyConnect(rawBody: string, headers: Headers, secret: string): boolean {
  const ts = headers.get("x-connect-timestamp") ?? "";
  const sig = (headers.get("x-connect-signature") ?? "").replace(/^v1=/, "");
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
```

Verify the **raw** body text, before parsing it. Connect waits 15 seconds for
an answer, does not follow redirects, and accepts up to 512 KB back.

---

## 3. Answering `form.open`: the fields

```json
{
  "title": "Daily generation form",
  "description": "One entry per site per day.",
  "submitLabel": "Save entry",
  "notice": { "tone": "warn", "text": "Bassi already has an entry for 09 Dec: sending again replaces it." },
  "fields": [
    { "type": "date", "id": "date", "label": "Date", "required": true, "refresh": true, "default": "2026-12-09" },
    { "type": "select", "id": "site", "label": "Site", "required": true, "refresh": true,
      "options": [{ "value": "bassi", "label": "Bassi – Sikar" }, { "value": "sadas", "label": "Sadas – Chittorgarh" }] },
    { "type": "section", "label": "Inverter readings (kWh)" },
    { "type": "number", "id": "inv_01", "label": "INV-01", "unit": "kWh", "min": 0, "required": true, "width": "quarter" },
    { "type": "sum", "label": "Total generation", "of": ["inv_01", "inv_02"], "unit": "kWh" },
    { "type": "choice", "id": "failure", "label": "Any grid / plant failure today?", "required": true,
      "options": [{ "value": "no", "label": "No" }, { "value": "grid", "label": "Grid failure" }, { "value": "plant", "label": "Plant failure" }] },
    { "type": "timeranges", "id": "outages", "label": "Outage times", "required": true, "showIf": { "field": "failure", "equals": ["grid", "plant"] } },
    { "type": "textarea", "id": "reason", "label": "Reason", "showIf": { "field": "failure", "equals": ["grid", "plant"] } },
    { "type": "select", "id": "weather", "label": "Weather", "required": true,
      "options": [{ "value": "Clear", "label": "Clear" }, { "value": "Lightly Cloudy", "label": "Lightly cloudy" }, { "value": "Partly Cloudy", "label": "Partly cloudy" }] },
    { "type": "textarea", "id": "remarks", "label": "Remarks" }
  ],
  "values": { "site": "bassi" }
}
```

| `type` | Sent back as | Extra properties |
| --- | --- | --- |
| `section` | (heading only) | `label`, `help` |
| `text`, `textarea` | string or `null` | `placeholder`, `maxLength`, `default` |
| `number` | number or `null` | `min`, `max`, `step`, `unit`, `placeholder`, `default` |
| `date` | `"YYYY-MM-DD"` | `min`, `max`, `default` |
| `time` | `"HH:MM"` (24-hour) | `default` |
| `select` | option `value` | `options` (up to 200), `placeholder`, `default` |
| `choice` | option `value` | `options` (up to 8), shown as buttons |
| `timeranges` | `[{ "from": "14:07", "to": "14:25" }]` | `max` (up to 12) |
| `sum` | (display only) | `of` (number field ids), `unit`, `decimals` |

Every input field can also have `required`, `help`, `width` (`full`, `half`,
`third`, `quarter`; phones show `quarter` two to a row), `showIf`
(`{ field, equals }`, where `equals` is a value or a list) and `refresh`.

- **`refresh`**: when the field changes, Connect sends `form.open` again with
  the current answers. Use it on **Site** (answer with that site's inverter
  boxes, e.g. 12 for Bassi and 7 for Sadas, straight from the site master) and
  on **Date** (add a `notice` if that site already has an entry for that day).
- **`values`**: answers to fill in, e.g. an existing entry being corrected.
- Field ids: letters, digits, `_ . -`, up to 60 characters. Up to 150 fields.
- **Connect asks ahead of time**: `form.open` is also sent when a member opens a
  channel with forms and when they paste a report, and again in the background when
  a remembered form is shown. Answering it must not save or change anything. Connect
  keeps an answer per site and date for up to 30 minutes in the member's tab.
- **An empty `options` list**: when a required list is empty (say, no sites for
  this person), the form doesn't open and the member is told which list is empty
  and to ask for access in the Suite, with the email address Connect sent. An
  optional empty list is left out. To give your own reason, answer with HTTP
  422 and `{ "message": "..." }`; the member sees that text.

Connect checks the shape strictly. If the answer doesn't match this format, the
member sees "Diwakar Suite sent a form Connect can't read (…)", with the first
problem named.

---

## 4. Answering `form.submit`: save, calculate, reply

Always check the answers again yourself; Connect's checks are only for convenience.

**Refuse** (nothing is posted; the member fixes it and sends again). Return
HTTP 200 or 422:

```json
{ "ok": false, "message": "INV-04 looks too high.", "errors": { "inv_04": "More than this inverter can make in a day" } }
```

**Accept**:

```json
{
  "ok": true,
  "text": "Bassi · 09 Dec 2026 · 15,678 kWh · 2 inverters need checking",
  "card": {
    "type": "table",
    "title": "Bassi – Sikar · 09 Dec 2026",
    "subtitle": "4.42 MWp · 12 inverters",
    "summary": [
      { "label": "Total", "value": "15,678 kWh" },
      { "label": "Best gen/kW", "value": "4.32" },
      { "label": "Need to check", "value": "2" },
      { "label": "Grid outage", "value": "14:07–14:25 (18 min)" }
    ],
    "columns": [
      { "header": "Inverter" }, { "header": "kWh", "align": "right" }, { "header": "Gen / kW", "align": "right" },
      { "header": "Gen %", "align": "right" }, { "header": "Remarks", "align": "center" }
    ],
    "rows": [["INV-01", "1,301", "3.54", "94.0%", "OK"], ["INV-04", "1,104", "3.00", "79.6%", "Need to Check"]],
    "tones": { "OK": "good", "Need to Check": "bad" },
    "footer": "Weather: Clear"
  },
  "mentions": ["site.engineer@diwakarsolar.com"],
  "message": "Saved: Bassi 09 Dec, 2 inverters need checking"
}
```

- `text` and `card` are posted in the channel **as the member's message**.
  With neither, Connect posts "Filled the Daily generation form".
- `mentions`: up to 20 emails to @mention (e.g. the site engineer when an
  inverter needs checking). Only members of the channel are mentioned and notified.
- `message` is shown only to the member who sent the form.
- For the **daily generation form** Connect makes the card itself: each inverter's
  generation per kW, its share of the site's best inverter and OK / Need to Check
  (below 85%), as in section 6. The Suite's `text`, `mentions` and the card's `link`
  are kept; without a `text` Connect writes one. Inverter DC loads are in
  `src/lib/site-report.ts` (`INVERTER_KW`): change them there when strings are changed.
- `card` is the same table card the incoming webhooks take (section 5).

---

## 5. The all-sites report: incoming webhook with a key

```
POST https://<connect>/api/hooks/<webhook id>
Authorization: Bearer <webhook secret>
Content-Type: application/json
```

```json
{
  "text": "Daily Solar Generation Report (All Sites) · 09 December 2026, Wednesday",
  "key": "daily-report-2026-12-09",
  "card": {
    "type": "table",
    "title": "Daily Solar Generation Report (All Sites)",
    "subtitle": "09 December 2026 · Wednesday",
    "summary": [{ "label": "Total", "value": "1,40,512 kWh" }, { "label": "Sites in", "value": "11 of 12" }],
    "columns": [
      { "header": "S.No", "align": "center" }, { "header": "Site name" }, { "header": "DC (kWp)", "align": "right" },
      { "header": "AC (kW)", "align": "right" }, { "header": "Actual gen. (kWh)", "align": "right" }, { "header": "Tilt", "align": "center" },
      { "header": "S.Y (units/kWp)", "align": "right" }, { "header": "PR (%)", "align": "right" }, { "header": "Inso.", "align": "right" },
      { "header": "DC CUF (%)", "align": "right" }, { "header": "AC CUF (%)", "align": "right" },
      { "header": "Grid outage (time)", "align": "center" }, { "header": "Remarks" }
    ],
    "rows": [
      ["1", "Sadas - Chittorgarh", "2903", "2065", "9763.00", "22°", "3.36", "Pending", "Pending", "14.01", "19.70", "14:07 – 14:08", "OK, Partly Cloudy Weather, Grid Failure = 18 M (Due to 33 kV supply outage from GSS side)"],
      ["12", "Bhojusar - Bikaner", "3280", "2475", "Pending", "22°", "Pending", "Pending", "Pending", "Pending", "Pending", "", ""]
    ],
    "tones": { "Pending": "warn" },
    "footer": "Insolation from #Insolation"
  }
}
```

- The first post with a key adds the report. Every later post with **the same
  key from the same webhook** replaces that card and its text (shown as edited)
  instead of posting again. Use one key per report day.
- If someone deleted the report, the next post with that key starts a new one.
- `key`: up to 120 letters, digits and `. _ : -`. A key needs a card.
- Card limits: up to 24 columns, 1000 rows, 256 KB. Members can save it as a
  picture (**Snapshot**) or an Excel file.

**When to post:** once every site and the insolation for the day are in, or at
a fixed cut-off (say 11:00), with missing sites shown as `Pending`. Post again
with the same key each time a late site arrives. Show `Pending`, not `0.00`,
for PR when insolation is missing.

---

## 6. Moving the Apps Script logic into the Suite

The Google Sheet script (`syncFormToOtherWorksheet`, `calculateValues`,
`createDailyGenerationReport`) works out its numbers like this. Port the maths
and keep the fixed values in the Suite's site master instead of in sheet
positions:

**Site master (fixed values):** per site: name and district ("Bassi - Sikar"),
DC kWp, AC kW, tilt (8° / 22°), and per inverter: name (INV-01…) and capacity
in kW (the sheet's "divisor" column; column F for Ganeshgarh, E elsewhere).
Current values from the script:

| Site | DC kWp | AC kW | Tilt | Inverters |
| --- | --- | --- | --- | --- |
| Sadas - Chittorgarh | 2903 | 2065 | 22° | 7 |
| Suaap - Phalodi | 3305 | 2700 | 22° | 9 |
| Bassi - Sikar | 4418 | 3300 | 8° | 12 |
| Budsu - Kuchaman | 2438 | 1925 | 8° | 7 |
| Jerthi - Sikar | 3361 | 2750 | 8° | 10 |
| Niwai - Tonk | 2640 | 2200 | 8° | 8 |
| Indo Ka Bas - Phalodi | 3274 | 2475 | 22° | 9 |
| Ganeshgarh - Sri Ganganagar | 3272 | 2475 | 22° | 9 |
| Budhwara - Pisangan | 4340 | 3300 | 8° | 12 |
| Kadel - Pushkar | 3124 | 2475 | 8° | 9 |
| Thikariya - Reengus | 4473 | 3300 | 8° | 12 |
| Bhojusar - Bikaner | 3280 | 2475 | 22° | 9 |

(Inverter counts are the `endRow - startRow + 1` of each site in the script's
`sheetConfig`.)

**Per inverter, per day** (the technician's form):

- generation per kW = inverter kWh ÷ inverter capacity (kW); 0 if either is 0
- best = the highest generation per kW at that site that day
- generation % = min(generation per kW ÷ best, 1)
- remarks = `Need to Check` when generation % < 85%, else `OK`
- site total = sum of the inverter kWh

**Per site, per day** (the all-sites report):

- S.Y = actual generation ÷ DC kWp
- PR (%) = S.Y ÷ insolation × 100 (`Pending` when there is no insolation reading)
- DC CUF (%) = actual generation ÷ (DC kWp × 24) × 100
- AC CUF (%) = actual generation ÷ (AC kW × 24) × 100
- grid outage = the reported time ranges; remarks = "OK, <weather> Weather" plus
  "Grid Failure = <minutes> M (<reason>)" or "Plant Trip = <minutes> M (<reason>)"

Keep outage times and the reason as separate answers (the `timeranges` and
`reason` fields above). Then the Suite never has to find them inside free text,
as the script does today.

---

## 7. Insolation

**Recommended: an `#Insolation` channel with its own form.** Use this when one
person enters every site's reading for the day.

```json
{
  "title": "Daily insolation",
  "fields": [
    { "type": "date", "id": "date", "label": "Date", "required": true, "refresh": true },
    { "type": "section", "label": "Insolation (kWh/m²)", "help": "Leave a site blank if its pyranometer reading isn't available." },
    { "type": "number", "id": "sadas", "label": "Sadas", "min": 0, "max": 12, "step": 0.01, "width": "quarter" },
    { "type": "number", "id": "bassi", "label": "Bassi", "min": 0, "max": 12, "step": 0.01, "width": "quarter" }
  ]
}
```

On `refresh` of the date, return `values` with the readings already saved for
that day, so the form doubles as a correction screen. On submit, save the
readings, reply with a short card, and re-post the day's all-sites report with
its key so PR fills in.

If technicians read the pyranometer at their own site, put an optional
`insolation` number field in the daily generation form instead. That is how the
Suite's own form works today.

---

## 8. Moving off the Google Form

1. Build the two Suite endpoints and the webhook poster. Add the forms in
   Connect and test them in a test channel.
2. For a week, run both: technicians use Connect; the Suite keeps importing the
   Google Form (its existing 30-minute sheet sync) for anyone who hasn't
   switched yet.
3. Turn the Google Form off. If management still wants the sheet, export from
   the Suite.

---

## 9. Filling a form from a pasted report

Technicians already write their day as a WhatsApp-style text report. They can
paste that text instead of typing every box:

- **In the channel:** paste the report in the message box. Connect shows
  *"This looks like a daily generation report"* with **Fill Daily generation from it**
  (or **Send as a message** to post the text as before).
- **In the form:** **Paste report** at the top of the form. **See the format** there
  shows the report with blanks for the chosen site and date (its own inverters), to
  copy or fill in on the spot.

Connect reads the text **in the member's browser or phone**, fills the form, and
shows what it filled plus anything to check ("Weather: "Cloudy Sky" isn't one of
the choices"). Nothing is sent until the member presses the form's send button,
so the Suite receives a normal `form.submit` and doesn't need to change.

When the report sets the **Site** or **Date** (fields marked `refresh`), Connect
first reloads the form so it has that site's inverter boxes, then fills them.

Answers are matched to the Suite's fields by type and label, not fixed ids:

| In the report | Fills |
| --- | --- |
| `Date: 13/12/2026` (also `13-12-26`, `2026-12-13`) | the `date` field |
| `Plant: 04.45 MW \| Thikariya site` | the `select` labelled *Site* (or *Plant*): the option starting with that name; small spelling differences are allowed (*Thikriya* → *Thikariya – Reengus*) |
| `INV- 01:- 1359.71 kWh / 22 String` (also `INV-1`, `Inverter 01`) | the `number` field labelled *INV-01* (and a field labelled *INV-01 strings*, if the form has one) |
| `Today:- 15814.64 kWh`, `MTD:- …`, `Insolation:- …` | number fields labelled *Today* / *Total generation*, *MTD*, *Insolation*, if the form has them; otherwise Today is checked against the sum of the inverters |
| `Weather:- Partly cloudy` | the *Weather* choice with the same words |
| `Grid Failure:- …`, `Plant Trip:- …` (`No` = none; times go only into *Outage times*, not into the reason) | the failure choice (*Grid failure* / *Plant failure* / *No*), the *Reason*, and *Outage times* from any "from – to" times in the text (`9:54 to 10:14`, `2:05 pm - 2:40 pm`) |
| `Inverter Fault`, `String Issue`, cleaning cycles and completion | added to *Remarks* when filled in |

A description can carry on to the next line (`On condition 09:00 am`). Blanks
such as `→ /`, `_ %` and `No` count as empty. Outage times written without a
"from – to" pair can't be read: the form asks for them.

The reading rules are in `src/lib/report-paste.ts` (the phone app uses a copy:
`npm run sync-shared` in `mobile/`).

---

## 10. Correcting an entry in Connect

Mistakes are fixed in Connect, not in the Suite. Under each posted entry,
**Edit entry** reopens the form with the answers that were sent. Saving sends
them to the Suite again, and the same post and its card are updated in place
(marked as edited) instead of posting again.

**Who sees Edit entry:** the person who filled it, the team's owners (e.g. the
O&M head) and organization owners/admins. Others in the channel see the post
only. Entries can't be edited once the post is deleted, the form is turned
off, or the channel is archived.

**What the Suite receives:** an ordinary `form.submit`, signed as usual, with
one extra block:

```json
{
  "event": "form.submit",
  "user": { "id": "…", "email": "om.head@diwakarsolar.com", "name": "O&M head" },
  "values": { "date": "2026-12-13", "site": "thikariya", "inv_03": 1367, "…": "…" },
  "entry": {
    "editing": true,
    "messageId": "…",
    "previousValues": { "date": "2026-12-13", "site": "thikariya", "inv_03": 67, "…": "…" },
    "submittedBy": { "id": "…", "email": "technician@diwakarsolar.com", "name": "Ramesh T." },
    "submittedAt": "2026-12-13T13:14:00Z"
  }
}
```

- `user` is the person **making the correction**; `entry.submittedBy` is who
  filled it first. Keep the entry credited to the technician and record the
  correction against `user` in the change history.
- If the date or site changed, `previousValues` says which entry to replace or
  remove.
- Answer exactly as for a new entry (`ok`, `text`, `card`, `mentions`). People
  newly @mentioned by the correction (e.g. an inverter that now needs checking)
  are notified.
- When the corrected day is already in the all-sites report, post the report
  again with its `key` so it updates too.

Connect keeps every correction (who, when, the answers before and after) in
`app_form_entry_changes`.

---

## 11. The all-sites daily performance report (made in Connect)

Connect posts the "Solar Daily Generation Performance Report" in the chosen channel **every day
at 11:30 AM** (India), for **the day before**: on the 29th it is the report of the 28th. Nobody
has to press anything, and it isn't posted earlier, even when all 12 sites are in. Sites that
haven't sent their daily generation form are "Pending" and the totals are of the others. Late
forms, corrections and insolation readings update the same post.

The timer is a Cloudflare cron trigger (`triggers` in `wrangler.jsonc`, in UTC), run by
`cloudflare-worker.mjs` through `/api/reports/daily`. It runs again at 11:40 AM in case the first
run fails. Its runs are listed in Cloudflare under the Worker's **Settings → Trigger events**.
If the time changes, change `postsAt` in `src/lib/site-report.server.ts` too.

- **Figures:** the sums of the sheet's Apps Script (section 6), in `src/lib/site-report.ts`,
  with the 12 sites' names and capacities. Generation is the sum of the inverter boxes.
  Rank is by daily yield (kWh/kWp, unrounded). Colours and the three lists at the top go by
  daily yield too: 2.00 or higher green, 1.00 to below 2.00 yellow, below 1.00 red (`BANDS`).
- **Layout:** the O&M team's PDF (1080 x 934 points). **Snapshot** and **PDF** under the
  report draw that page (`src/lib/report-page.ts`); **Excel** has the same table.
- **Insolation:** from the insolation form (a number box named after each site), or an
  *Insolation* box in the generation form. None: a dash. Over 10 kWh/m²: "Check insolation".
- **Remarks:** "OK, <weather> Weather, Grid Failure = 1 H 25 M (<reason>)", counting
  07:00 to 19:00. A single outage list for both a grid failure and a plant trip is shown
  as "Total Shutdown = 19 M, Grid Failure (…), Plant Trip (…)".
- **After it is posted**, a site whose entry moved to another day shows as "Pending".
  A deleted entry counts from the next update of that day's report.
- **Reasons:** `src/lib/site-reasons.ts` has each site's usual grid reason (filled in when
  *Grid failure* is chosen) and the list under the reason box, from the report sheets of
  July to December 2026.
- **The channel** is set once in the database, with the service key:
  `select public.set_site_report_channel('<conversation id>', '<user id>');`
  It is then listed under that channel's **Incoming webhooks** as "Sites daily report";
  removing it there stops the report.
- Needs `supabase/migrations/20261228000100_sites_daily_report.sql`.

## 12. Reports from Google Drive

The O&M team keeps a Google Sheet for each month ("Sites DC Load Dec 2026") in a Drive folder, in
"2026 Generation Data" and "2027 Generation Data". Its "Daily Report" tab gets a new report every
morning, newest on top. `docs/integrations/drive-daily-report.gs` is a Google Apps Script that looks
there every 10 minutes and posts each new day's report as a table card (Snapshot, Excel, PDF,
Open sheet), through an incoming webhook. It only reads the sheets.

- **Setup:** create an incoming webhook in the channel; at script.google.com, with an account that
  can open the folder, make a project with the script; add `CONNECT_URL` and `CONNECT_SECRET` under
  Project Settings → Script Properties; run `setup`, then `postLatest` to try it.
- **The table:** in the sheet's theme (`"style": "report"` with colour bands): the sheet's own columns
  and its totals row if it has one. A site's colour is its unrounded daily yield (generation / DC
  capacity): green from 2.00, yellow from 1.00, red below. A site without generation has no colour.
- **Which sheets:** this month's and last month's, found by the month and year in the name. A new
  month's sheet needs a name like "Sites DC Load Jan 2027" and a "Daily Report" tab.
- **When:** when a report is the same at two checks in a row (10 to 20 minutes). A report with a site
  at 0 waits until 11:30 AM on the next day and then says which sites are at 0. Reports older than 14
  days are not posted.
- **Once a day:** the key `daily-report-<day>` belongs to one post. A correction made in the sheet
  later is not picked up by itself: `postLatest` updates the newest day's post, `postLastWeek` the last 7 days.
- **If Connect or Google can't be reached,** the report is tried again at the next run and Google e-mails the script's owner.
- **Files:** the same webhook also takes a file: `POST /api/hooks/<id>` with `multipart/form-data`: `file` (PDF, PNG, JPG or XLSX,
  up to 9 MB), `key` and optionally `text`. The same key is posted once. Needs
  `supabase/migrations/20261231000100_webhook_files.sql`.
