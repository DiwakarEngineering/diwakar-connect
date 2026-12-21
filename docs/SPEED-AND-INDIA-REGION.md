# Speed: what was slow, what changed, and moving the servers to India

## What made Connect slow

| Problem | Effect | Fixed |
|---|---|---|
| Every new message made every online person's app reload the chat list, channel list and badges 3–4 times (web), and on the phone once per message plus a "delivered" request per message | One busy channel turned into hundreds of heavy database requests a minute, slowing everyone | Yes: one reload per burst of messages (at most about once a second); "delivered" at most every 3 seconds |
| Unread counts counted every unread message in every chat and channel, with no limit | The chat list query grew slower as channels got busier | Yes: a dedicated index, and counts stop at 100 (badges already show "99+") |
| Opening a chat waited for 3–5 database requests one after another before messages were even requested | Opening a channel took 5 trips to the database plus 1 for the messages | Yes: one request (`get_conversation_overview`), then the messages |
| Every page and every chat switch checked the sign-in with Supabase Auth on the server, twice, then loaded profile, then role and settings | 2–4 trips to Supabase before the page could start | Yes: the sign-in is verified on the server without a trip (see "JWT signing keys" below), and profile, role and settings load together |
| The website's server could run far from the database | Each of those trips crossed continents | Smart Placement is on in `wrangler.jsonc` |

Measured on test data (150 people, 78 chats and channels, 42,000 messages):

| Query | Before | After |
|---|---|---|
| Chat list (`list_my_conversations`) | 58 ms | 21 ms |
| Channel list (`list_my_channels`) | 47 ms | 5 ms |
| Requests before a channel's messages are requested | 5 | 1 |

These run on every new message for every person online, so the saving multiplies.

## To release

1. Apply the database update `supabase/migrations/20261218000100_speed.sql` (after the two
   channel-forms updates). The app works before it is applied: it falls back to the old
   step-by-step requests.
2. Deploy the website (push to `main`).
3. Build a new phone app version for the phone-side changes.

## Is the server in India?

Two services decide how fast Connect feels. Check both:

**Supabase (chat, all data).** Supabase Dashboard → Project Settings → General → **Region**.
It should be **South Asia (Mumbai) – ap-south-1**. Every message, chat open and list reload goes
there and back. From India, Mumbai is roughly 20–50 ms per trip; Singapore about 60–90 ms;
Europe or the US 150–300 ms.

**LiveKit (calls and meetings).** If it is LiveKit Cloud (`LIVEKIT_URL` ends in
`.livekit.cloud`), people are connected to the nearest LiveKit server automatically, including
in India: nothing to move. If LiveKit runs on your own server, that server must be in India
(for example AWS Mumbai or a Bengaluru data centre) and have TURN set up.

### Moving Supabase to Mumbai

Supabase cannot change a project's region. Moving means a new project in Mumbai and copying
everything across. Plan about half a day, out of working hours.

1. Create a new project in **South Asia (Mumbai)**, on the same plan.
2. Apply every file in `supabase/migrations` in order (`supabase link` then `supabase db push`).
3. Copy the data, including sign-in accounts: `pg_dump --data-only` of the `public` and `auth`
   schemas from the old database, then restore into the new one (Supabase's guide:
   "Migrating within Supabase").
4. Copy the files in Storage (bucket `attachments` and the others), keeping the same paths.
5. In the new project, repeat the Auth settings: Site URL, redirect URLs, email (SMTP) and
   templates, and turn on the same sign-in methods.
6. Change the Supabase address and keys:
   - Cloudflare Worker → Settings → Variables and Secrets (`SUPABASE_SERVICE_ROLE_KEY` and the
     others);
   - `.github/workflows/deploy-diwakarsolar.yml` (`NEXT_PUBLIC_SUPABASE_URL`,
     `NEXT_PUBLIC_SUPABASE_ANON_KEY`);
   - `mobile/app.json` (`supabaseUrl` and the key): the phone app needs a new build;
   - the LiveKit webhook and the Suite's webhooks keep pointing at Connect, so they don't change.
7. Everyone signs in again once. Keep the old project read-only for a week, then delete it.

### JWT signing keys

Supabase Dashboard → Project Settings → **JWT Keys**. If the project still uses the legacy
shared secret, migrate to the new asymmetric signing keys. Then the website verifies each
sign-in itself instead of asking Supabase Auth on every page and chat switch. Without it the
website still works, with one extra trip per page (as before).

### Database size

On the Free plan the database is very small (shared CPU) and is paused after a week without use. For staff use, the Pro plan
with at least the Small compute size keeps it responsive (Project Settings → Compute and Disk).
