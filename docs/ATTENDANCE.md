# Attendance from chat

Staff mark attendance by posting in the office's attendance channel. Connect
records who and when, and the team's owners (HR) see and correct the register.

## What staff do

- Post any message in the attendance channel in the check-in window, or press
  **Mark attendance** above the messages. The first message counts; later ones
  change nothing. The mark appears under the message: `✓ Present · 9:42 AM` or
  `✓ Late · 10:31 AM`.
- A message in the check-out window records leaving:
  `✓ Check-out · 6:15 PM · 8 h 33 min`. Check-out is optional.
- A message outside the window doesn't count, and the person is told so
  privately.
- Editing or deleting the message doesn't change the attendance. Only HR can.
- Marking happens in the database, so it works from the website and from any
  version of the phone app. The bar and the ✓ marks in the phone app need a
  version built after this change.

The server's clock and India time decide, not the phone's clock.

## Setting it up

1. Apply `supabase/migrations/20261226000100_attendance.sql`. Until then nothing
   changes in Connect.
2. Create a team for the office (or use one), with the staff as members and HR
   as team owner. Add a channel, for example **Attendance**.
3. An administrator opens the channel's menu in the Teams list → **Attendance**,
   checks the rules and presses **Save rules**. After that HR can change the
   rules without an administrator.

| Rule | Filled in at first |
| --- | --- |
| Check-in opens | 9:00 AM |
| Present until | 10:15 AM |
| Late until | 11:00 AM |
| Check-out | 5:30 PM to 8:00 PM, optional |
| Working days | Monday to Saturday |
| Holidays | none; add the year's list |

A person has one record per day, even with attendance channels in two offices.

## What HR does

**Register** (in the bar of the channel, or the channel menu → Attendance):

- one day at a time, with how many of the staff are at work;
- **Correct** sets Present, Late, Leave or Absent. A reason is required, the
  person is told and the change is written to the audit log;
- **Month in Excel** has one row per person and one column per day.

Nobody is set to Absent automatically: a day without a message is "Not marked".

## Not included

- No location or office-network check: someone can mark from home.
- Records stay in Connect. They are not sent to Diwakar Suite.
