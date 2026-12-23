# Moving Connect's Supabase from Tokyo to Mumbai (Free plan)

Connect's database is in **Tokyo (ap-northeast-1)**. From India every message, chat open and
list reload makes a round trip of about 100–130 ms to Tokyo; to **Mumbai (ap-south-1)** it is
about 20–50 ms. Supabase cannot change the region of a project, so the move is: make a new
free project in Mumbai, copy everything into it, and point the website and phone app at it.

Nothing is deleted. The Tokyo project is only read during the move, and is kept for a week
afterwards in case anything needs to be copied again.

**What is copied:** the database structure, every row (chats, messages, teams, channels,
forms, meetings, settings, audit log), sign-in accounts with their **same passwords**, and
every stored file (attachments, avatars).
**What is not copied:** who is signed in. Everyone signs in once more after the move.

Time: about **1–2 hours**, plus the phone app build. Do it outside working hours; chat is
unavailable from step 5 to step 8.

---

## Status (23 Dec 2026)

Done through the Supabase connector, so most of the steps below are no longer needed:

- Mumbai project **Diwakar-Connect-Mumbai** created (`zxcslqgfeffamyjdkuky`, ap-south-1, Free).
  URL `https://zxcslqgfeffamyjdkuky.supabase.co`, publishable key
  `sb_publishable_MWm_FpFYfG2RaSQjUQwbow_FeWb-O9_`.
- All 18 migrations applied; structure checked identical to Tokyo.
- Trial copy of all data and sign-in accounts: every table identical to Tokyo.
- `mobile/app.json` points at Mumbai (version 1.4.4); build it, but hand it out only on the day.

Left to do:

1. Mumbai dashboard: Auth URL configuration, SMTP and email templates, sign-in providers
   (step 2 below); check JWT Keys shows ECC (step B.4).
2. On the day: stop the website (step 5), final data copy (done by Claude through the
   connector, under a minute), copy the 5 attachment files (step 3 / below), switch the
   website (step 7), check (step 8), hand out the phone app.

The 5 files in the `attachments` bucket, to upload to the same folder paths in Mumbai if
the `storage` step is not used:

- `7e391d24-4765-499c-83d1-032753eeed9c/27935641-7ba0-528c-81e7-0b745d5edbef/` — 3 files
- `dd77dc9e-a4f7-4c1b-b53b-f6c4d2ca2dd4/b339afcd-9709-5c5d-8fe5-c6f9f05fa73e/` — 1 file
- `fe6d3fc3-d7d6-4ef2-8c3a-fa2736af7414/ca3b260b-f56d-5eba-8f90-85f752395a5e/` — 1 file

---

## Before the day

### A. Make room for a second free project

A Free organization can have **2 active projects**. Supabase Dashboard → your organization
(FREE) → Projects. If there are already two, pause one you don't use (Project → Settings →
General → Pause project). The Tokyo Connect project must stay running until the move is done.

### B. Create the Mumbai project

1. Supabase Dashboard → **New project**, in the same FREE organization.
2. Name: `Diwakar-Connect` (any name works). Choose a strong database password and keep it
   in your password manager. **Never paste it into a chat.**
3. Region: **South Asia (Mumbai)**. Plan: Free.
4. When it is ready: Project Settings → **JWT Keys**. The current key should be
   **ECC (P-256)**, as on the Tokyo project. If it shows "Legacy JWT secret", click
   *Migrate JWT secret* and rotate to the ECC key.

Write down the new project's **ID** (Project Settings → General → Project ID, 20 letters).

### C. Set up the Windows PC that runs the move

Install **Node.js 22 LTS** (nodejs.org) and **Git**. Then in PowerShell:

```powershell
git clone https://github.com/DiwakarEngineering/diwakar-connect.git
cd diwakar-connect
npm ci
```

Create a file named `.env.move` in the `diwakar-connect` folder (Notepad → Save as →
"All files"). It is ignored by Git and is never uploaded. Fill it in like this:

```
# Tokyo (old) project
OLD_DB_URL=postgresql://postgres.vnirohyvgppeikjgjiot:OLD-DB-PASSWORD@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres
OLD_SUPABASE_URL=https://vnirohyvgppeikjgjiot.supabase.co
OLD_SECRET_KEY=sb_secret_...

# Mumbai (new) project
NEW_PROJECT_REF=the-new-project-id
NEW_DB_URL=postgresql://postgres.the-new-project-id:NEW-DB-PASSWORD@aws-0-ap-south-1.pooler.supabase.com:5432/postgres
NEW_SUPABASE_URL=https://the-new-project-id.supabase.co
NEW_SECRET_KEY=sb_secret_...
```

Where to find each value, in each project:

- `*_DB_URL`: click **Connect** at the top of the project → **Session pooler** → copy the
  URI and put the database password in place of `[YOUR-PASSWORD]`. Use the Session pooler
  (port 5432), not "Direct connection": direct needs IPv6, which most Indian ISPs don't give.
  Copy the address exactly as shown; the `aws-0-…` part above is only an example.
- `*_SUPABASE_URL`: Project Settings → Data API → Project URL.
- `*_SECRET_KEY`: Project Settings → API Keys → **Secret keys** (`sb_secret_…`), or the legacy
  `service_role` key. This key bypasses all security rules: keep it only in this file.

Check that both projects can be reached and see what will be copied:

```powershell
node scripts/move-project.mjs check
```

It prints the number of tables, rows, accounts and files in Tokyo. Nothing is changed.

### D. Build the phone app for Mumbai (can be done a day early)

The phone app has the Supabase address built in, so it needs a new build. In
`mobile/app.json`, under `"extra"`, change:

- `supabaseUrl` → the new Project URL (`https://the-new-project-id.supabase.co`)
- `supabaseAnonKey` → the new project's **publishable** key (Project Settings → API Keys,
  `sb_publishable_…`; it is safe to put in the app)

and raise `"version"` (for example 1.4.3 → 1.4.4). Build as usual (`docs/ANDROID.md`,
`mobile/README.md`), but **don't hand out the new app until step 8**: before the move it would
sign in to an empty project.

---

## On the day

### 1. Copy the structure

```powershell
node scripts/move-project.mjs schema
```

Applies every file in `supabase/migrations` to the Mumbai project, in order: tables, security
rules, functions, storage buckets, realtime, meeting reminders. Safe to run again; it skips
what is already there.

### 2. Copy the sign-in settings (Supabase Dashboard, Mumbai project)

Open the same pages in the Tokyo project side by side and copy:

- Authentication → **URL Configuration**: Site URL (`https://connect.diwakarsolar.com`) and
  every Redirect URL.
- Authentication → **Emails** → SMTP settings (the sender address and mail server), and the
  **Invite user** and **Reset password** templates. The repo copies are in
  `supabase/templates/invite.html` and `recovery.html`.
- Authentication → **Sign In / Providers**: the same methods on and off as in Tokyo (and
  "Allow new users to sign up" set the same way).
- Authentication → Rate limits, if they were changed in Tokyo.

### 3. Copy the files (first pass, while chat is still on)

```powershell
node scripts/move-project.mjs storage
```

Copies every attachment and avatar to Mumbai, with the same paths. Files are big, so doing
this first keeps the offline time short. It can be stopped and run again at any time: it skips
files already copied.

### 4. Tell everyone

"Connect will be offline from HH:MM for about an hour. Afterwards, sign in again (same
password). Android: install the new app version 1.4.4."

### 5. Stop new messages in Tokyo

So that nothing is written to Tokyo after the copy starts, turn the website off for the
duration: Cloudflare Dashboard → Workers & Pages → the Connect worker → Settings → Domains &
Routes → disable `connect.diwakarsolar.com` (re-enable it in step 7). Phone app users: ask them
not to send messages during the window.

### 6. Copy the data

```powershell
node scripts/move-project.mjs data
node scripts/move-project.mjs storage
node scripts/move-project.mjs verify
```

- `data` copies every row and every sign-in account in one go. If anything fails, the Mumbai
  project is left exactly as it was, and the message says why. It refuses to run if Mumbai
  already has accounts; to copy again from scratch, add `--force`.
- `storage` again picks up files uploaded since step 3.
- `verify` compares Tokyo and Mumbai table by table and bucket by bucket. Every line should
  say `ok`, ending with **Everything matches**.

### 7. Point the website at Mumbai

**Cloudflare** (Workers & Pages → the Connect worker → Settings → Variables and Secrets):

- `SUPABASE_SERVICE_ROLE_KEY` → the Mumbai **secret** key.
- If `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` are listed there, change them
  to the Mumbai values too.
- LiveKit and the other settings stay the same.

**GitHub** (repository → Settings → Secrets and variables → Actions → **Variables** tab →
New repository variable):

- `SUPABASE_URL` = the Mumbai Project URL
- `SUPABASE_PUBLISHABLE_KEY` = the Mumbai publishable key (`sb_publishable_…`)

Then run the deploy: repository → Actions → "Deploy to connect.diwakarsolar.com" → Run
workflow (on `main`). The website is built with the new address (no code change needed). When
it finishes, re-enable the `connect.diwakarsolar.com` route from step 5.

### 8. Check, then hand out the new phone app

On `https://connect.diwakarsolar.com`:

1. Sign in with your normal password.
2. Open a chat: old messages are there; send a message from two accounts and see it arrive.
3. Open an old attachment, and an avatar.
4. Fill a channel form; start a short call.

Then share the new Android build (and the TestFlight build for iPhone), and commit the
`mobile/app.json` change.

### 9. Afterwards

- Old phone-app installs still point at Tokyo. One day after the move, **pause the Tokyo
  project** (Project Settings → General → Pause project): old installs then can't sign in,
  which reminds people to install the new version. A paused free project can be restored for
  90 days if anything is missing.
- Delete `.env.move` from the PC (it holds the database passwords and secret keys).
- After a week with no problems, delete the Tokyo project.
- Rotate the Tokyo database password if it was shared with anyone.

---

## If something goes wrong

| Message | What to do |
| --- | --- |
| `Can't connect to the OLD/NEW database` | Check the password in the URL, and that it is the **Session pooler** address. Passwords with `@`, `#`, `/` or `%` must be URL-encoded (`@` → `%40`), or reset the password to letters and digits. |
| `Safety check: …` | The URLs in `.env.move` are mixed up or the project ID is wrong. Nothing was changed. |
| `The NEW project is missing tables` | Run `schema` first. |
| `Copy failed; the NEW project was left unchanged` | Send the message (not the `.env.move` file) to the developer. Mumbai is untouched; Tokyo is untouched. |
| `verify` shows `DIFF` for a table | Something was written to Tokyo after the copy. Run `data --force`, then `verify` again. |
| `verify` shows `DIFF` for files | Run `storage` again; it only copies what is missing. |
| A user can't sign in after the move | Use "Forgot password", or reset them from the admin page. Their account and data were copied. |

To go back to Tokyo at any point before step 9: put the GitHub variables back (or delete them),
restore the Cloudflare secret key, and run the deploy again. Tokyo was never changed.
