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

## Second pass (website, 25 December 2026)

The database now answers in 5 to 17 ms, so what was left was in the website: too many trips one
after another, the same lists loaded again and again, and code files checked on every load.

| Problem | Fixed |
|---|---|
| Opening a chat waited for the web server, then the chat details, then the messages | The chat opens without the web server; details and messages load together, starting when the pointer reaches the chat |
| Going back to a chat or page loaded everything again behind a spinner | Shown at once from this tab's memory, then refreshed. Memory only, for one person, emptied on sign-out |
| The chat list, Teams, Home, search, forwarding and incoming calls each loaded their own copy of the chat and channel lists | One shared copy (`ActivityProvider`) |
| Teams asked "can I manage this team?" once per team on every message | One request for all teams |
| An incoming call loaded the whole chat list before ringing | Rings straight away |
| Every message on screen was redrawn every 8 seconds and whenever anyone typed or came online | Only what changed is redrawn |
| Browsers re-checked every code file on every load | Kept for good (`public/_headers`); file names change with each release |
| Each profile picture and photo asked for its own link | One request for all of them; picture links last 8 hours |
| Several files uploaded one by one | Uploaded together |
| Panels and dialogs were part of the chat's first download | Loaded afterwards: 286 kB down to 245 kB |

Measured in the local preview with 120 ms added to every request:

| Action | Before | After |
|---|---|---|
| Open a chat | 0.82 s | 0.21 s |
| Go back to a chat | 0.81 s | 0.05 s |
| Open a channel | 0.81 s, 26 requests | 0.22 s, 16 requests |
| Open the Chat page | 0.83 s | 0.08 s |

No database update is needed for this pass.

## Phone app 1.4.5 (25 December 2026)

The same fixes as the website, plus a few that only matter on a phone. The new version has to be
installed; no database or website update is needed.

| Problem | Fixed |
|---|---|
| Opening the app waited for sign-in, profile and lists, one after another, behind an empty screen | Opens straight to the lists from last time, then refreshes them. The account is still checked: a suspended person is stopped as soon as the server answers |
| Opening a chat loaded the details, then the messages | Loaded together, starting at the tap |
| The first opening of a chat always waited for the server | The 10 most recent chats and 6 most recent channels (unread first) are loaded quietly after the app opens (`chat/warm-chats.ts`); this doesn't mark them as read |
| Going back to a chat loaded it again behind a spinner | Shown at once from memory, then refreshed; anything edited or deleted meanwhile is corrected |
| The chat list, Teams, Calls and each call screen loaded their own copy of the lists, and Teams asked once per team who manages it | One shared copy (`providers/activity.tsx`); one request for all teams |
| Every message was redrawn when one arrived, and the whole list whenever anyone came online | Only the rows that changed (`chat/message-row.tsx`); typing stays inside the message box (`chat/composer.tsx`) |
| Pictures were downloaded again whenever their link was renewed; one request per picture | Kept on the phone under their own name; one request for all links |
| Several files uploaded one by one | Three at a time |
| The first live connections joined before the sign-in was known, so they were refused or silent until a retry | They wait for the sign-in (`lib/supabase.ts`) |

What is kept on the phone (`lib/session-cache.ts`): the chat, channel, meeting and people lists, my
profile and picture links, in the app's private cache folder, which is not part of the phone's cloud
backup. Conversations are only kept in memory. All of it is deleted on sign-out, on suspension, and
ignored after 7 days without use.

Measured in a browser build of the app with 120 ms added to every request:

| Action | 1.4.4 | 1.4.5 |
|---|---|---|
| Open the app to the chat list | 1.6 s | 0.2 s |
| Open a recent chat for the first time | 0.41 s | 0.09 s |
| Go back to a chat | 0.37 s | 0.04 s |
| Open a recent channel | 0.34 s | 0.04 s |
| Open a chat from People | 0.65 s | 0.21 s |
| Open Teams | 0.36 s | 0.03 s |
| Five messages arriving | 17 requests | 9 requests |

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

Done on 23 December 2026: Connect runs on a Mumbai project. Supabase cannot change a project's
region, so the move was a new free project in Mumbai and a full copy. Step-by-step guide, including the
copy tool (`scripts/move-project.mjs`): **[MOVE-TO-MUMBAI.md](MOVE-TO-MUMBAI.md)**.

### JWT signing keys

Supabase Dashboard → Project Settings → **JWT Keys**. If the project still uses the legacy
shared secret, migrate to the new asymmetric signing keys. Then the website verifies each
sign-in itself instead of asking Supabase Auth on every page and chat switch. Without it the
website still works, with one extra trip per page (as before).

### Database size

On the Free plan the database is very small (shared CPU) and is paused after a week without use. For staff use, the Pro plan
with at least the Small compute size keeps it responsive (Project Settings → Compute and Disk).
