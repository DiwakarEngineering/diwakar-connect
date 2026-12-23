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

Connect's project is in Tokyo (ap-northeast-1). Supabase cannot change a project's region, so
the move is a new free project in Mumbai and a full copy. Step-by-step guide, including the
copy tool (`scripts/move-project.mjs`): **[MOVE-TO-MUMBAI.md](MOVE-TO-MUMBAI.md)**.

### JWT signing keys

Supabase Dashboard → Project Settings → **JWT Keys**. If the project still uses the legacy
shared secret, migrate to the new asymmetric signing keys. Then the website verifies each
sign-in itself instead of asking Supabase Auth on every page and chat switch. Without it the
website still works, with one extra trip per page (as before).

### Database size

On the Free plan the database is very small (shared CPU) and is paused after a week without use. For staff use, the Pro plan
with at least the Small compute size keeps it responsive (Project Settings → Compute and Disk).
